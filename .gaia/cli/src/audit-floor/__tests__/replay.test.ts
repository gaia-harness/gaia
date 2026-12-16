import {describe, expect, test} from 'vitest';
import {z} from 'zod';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runTypeScript} from '../../util/run-typescript-fixture.js';
import {
  checkoutDigest,
  loadLabels,
  loadMachineryDigests,
  loadTapes,
  machineryDrift,
} from '../load.js';
import {
  inlineScriptDigests,
  isCounted,
  replayRun,
  scopeRules,
  scoreRule,
} from '../replay.js';
import type {ScopeRule} from '../replay.js';
import {
  contentDigest,
  MACHINERY_DIGESTS_FILE,
  machineryCallFiles,
  packageDescriptorFiles,
  securityTraces,
} from '../tape.js';
import type {RunTape} from '../tape.js';

// The committed floor: tapes of every measured re-run, recorded with no
// security history, the non-security labels, and the rows each rule is
// already known to drop. The security labels, and tapes recorded with the
// real security history, stay on the maintainer's machine and are scored
// there with replay-cli.ts.
const FLOOR = path.resolve(
  import.meta.dirname,
  '../../../test-fixtures/audit-floor'
);
// This checkout: the machinery the replay reads.
const REPOSITORY = path.resolve(import.meta.dirname, '../../../../..');
const REPLAY_CLI = path.resolve(import.meta.dirname, '../replay-cli.ts');
// Each replay-cli run is bounded by this, and the test that runs it four times
// gets all four plus room for its own work, so a slow run under CI load is
// killed by its own bound rather than the test's.
const REPLAY_TIMEOUT = 15_000;

// This checkout's package registry, which names the descriptors the taped
// calls read; absent, the loader's built-in one applies.
const readRegistry = (): string | undefined => {
  try {
    return readFileSync(path.join(REPOSITORY, '.gaia/packages.json'), 'utf8');
  } catch {
    return undefined;
  }
};
const tapes = loadTapes(path.join(FLOOR, 'tapes'));
const labels = loadLabels(path.join(FLOOR, 'labels.json'));
const baseline = z
  .record(z.literal(scopeRules), z.array(z.string()))
  .parse(
    JSON.parse(readFileSync(path.join(FLOOR, 'baseline.json'), 'utf8'))
  ) satisfies Record<ScopeRule, string[]>;

const scores = Object.fromEntries(
  scopeRules.map((rule) => [
    rule,
    scoreRule(rule, {machinery: REPOSITORY, rows: labels, tapes}),
  ])
) as Record<ScopeRule, ReturnType<typeof scoreRule>>;

const byText = (first: string, second: string): number =>
  first.localeCompare(second);

/** The first tape with its first driver call taken out, and that call's key. */
const withFirstCallDropped = (): {dropKey: string; tape: RunTape} => {
  const [tape] = tapes;
  const driver = tape?.rules.driver;
  const dropKey = Object.keys(driver?.calls ?? {})[0];

  if (tape === undefined || driver === undefined || dropKey === undefined) {
    throw new Error('the first tape holds no driver call');
  }

  const calls = Object.fromEntries(
    Object.entries(driver.calls).filter(([key]) => key !== dropKey)
  );

  return {dropKey, tape: {...tape, rules: {driver: {...driver, calls}}}};
};

const tapeOf = (pullRequest: number, run: number): RunTape => {
  const tape = tapes.find(({n, pr}) => pr === pullRequest && n === run);

  if (tape === undefined) throw new Error(`no tape ${pullRequest}-${run}`);

  return tape;
};

describe('audit floor replay', () => {
  test('the floor holds tapes and labelled rows, and every row it counts has a tape for each run that raised it', () => {
    const counted = labels.filter(isCounted);

    expect(tapes.length).toBeGreaterThan(0);
    expect(counted.length).toBeGreaterThan(0);
    expect(scores.driver.untaped).toEqual([]);
    expect(scores.driver.unscored).toEqual([]);
  });

  test.each(scopeRules)(
    'every tape answers each question the %s tier plan asks',
    (rule) => {
      expect(scores[rule].missing).toEqual([]);
    }
  );

  // The CI half of the floor: a change to the tier plan that stops reviewing
  // a labelled real finding fails here before merge. A drop the maintainer
  // accepts goes into baseline.json with the change that causes it, and an
  // entry whose drop has gone away fails too, so it cannot hide a later
  // regression on the same row.
  test.each(scopeRules)(
    "the %s rule's drops match the baseline exactly",
    (rule) => {
      expect(scores[rule].dropped.toSorted(byText)).toEqual(
        baseline[rule].toSorted(byText)
      );
    }
  );

  test('no committed tape shows which pull requests raised a security finding', () => {
    expect(
      tapes.flatMap((tape) =>
        securityTraces(tape).map((trace) => `${tape.pr}-${tape.n}: ${trace}`)
      )
    ).toEqual([]);
  });

  // CI scores the taped answers without comparing the taped scripts to this
  // checkout (replay-cli.ts says why); it checks only that the digest file
  // covers every file the tapes' calls stand for. The descriptors follow the
  // registry as recorded, which this checkout holds only while the registry is
  // unchanged; once it changes, the local drift check reports the registry and
  // this test checks coverage of every file but the package descriptors.
  test('the machinery digests cover every file the taped calls stand for', () => {
    const {files} = loadMachineryDigests(path.join(FLOOR, 'tapes'));
    const registry = readRegistry();
    const isRegistryRecorded =
      files['.gaia/packages.json'] ===
      (registry === undefined ? null : contentDigest(registry));
    const isComparable = (file: string): boolean =>
      isRegistryRecorded || !file.endsWith('gaia.package.json');

    expect(Object.keys(files).filter(isComparable)).toEqual(
      machineryCallFiles(tapes, registry).filter(isComparable)
    );
  });

  test('the package descriptors follow the registry the way the package loader resolves it', () => {
    expect(packageDescriptorFiles(undefined)).toEqual([
      'apps/web/gaia.package.json',
    ]);
    expect(
      packageDescriptorFiles(
        JSON.stringify([
          {name: 'root', path: '.'},
          {name: 'api', path: 'apps/api'},
        ])
      )
    ).toEqual(['gaia.package.json', 'apps/api/gaia.package.json']);
    expect(packageDescriptorFiles('not json')).toEqual([]);
  });

  test('machinery drift names each taped file whose content changed, appeared or went away', () => {
    const scratch = mkdtempSync(path.join(tmpdir(), 'machinery-drift-test-'));

    try {
      writeFileSync(path.join(scratch, 'kept.sh'), 'kept\n');
      writeFileSync(path.join(scratch, 'changed.sh'), 'changed\n');
      writeFileSync(path.join(scratch, 'appeared.sh'), 'appeared\n');

      expect(
        machineryDrift(
          {
            files: {
              'appeared.sh': null,
              'changed.sh': contentDigest('recorded\n'),
              'gone.sh': contentDigest('gone\n'),
              'kept.sh': contentDigest('kept\n'),
            },
            revision: 'r',
            scripts: [],
          },
          scratch
        )
      ).toEqual(['appeared.sh', 'changed.sh', 'gone.sh']);
    } finally {
      rmSync(scratch, {force: true, recursive: true});
    }
  });

  test('the committed run table leaves out the tier the live driver chose', () => {
    const runs = z
      .array(z.looseObject({run: z.string()}))
      .parse(JSON.parse(readFileSync(path.join(FLOOR, 'runs.json'), 'utf8')));

    expect(runs.length).toBeGreaterThan(0);
    expect(
      runs.filter((run) => Object.hasOwn(run, 'tier')).map((run) => run.run)
    ).toEqual([]);
  });

  test(
    'the replay command exits 0 on the committed floor, and 1 when a counted row has no tape, a taped machinery file drifted or an inline tier-plan script changed',
    () => {
      const scratch = mkdtempSync(path.join(tmpdir(), 'replay-cli-test-'));
      const scratchTapes = path.join(scratch, 'tapes');

      // The committed tapes, with digests of this checkout's machinery, so the
      // command's drift check passes whatever the taped scripts say today.
      const scripts = inlineScriptDigests(tapes, REPOSITORY);

      const writeDigests = (
        files: Record<string, null | string>,
        recordedScripts: readonly string[] = scripts
      ): void => {
        writeFileSync(
          path.join(scratchTapes, MACHINERY_DIGESTS_FILE),
          JSON.stringify({files, revision: 'r', scripts: recordedScripts})
        );
      };

      const replay = (labelFile: string): {status: number; stderr: string} => {
        try {
          runTypeScript(
            REPLAY_CLI,
            ['--tapes', scratchTapes, '--labels', labelFile],
            // Bounded inside the test's timeout, so a hung replay is killed.
            {stdio: 'pipe', timeout: REPLAY_TIMEOUT}
          );

          return {status: 0, stderr: ''};
        } catch (error) {
          const {message, signal, status, stderr} = error as {
            message: string;
            signal?: null | string;
            status?: null | number;
            stderr?: string;
          };

          // A replay killed at REPLAY_TIMEOUT, or one that never spawned, has
          // no exit status: fail naming the cause rather than as `null`.
          if (typeof status !== 'number') {
            throw new TypeError(
              `the replay gave no exit status (signal ${signal ?? 'none'}, REPLAY_TIMEOUT ${REPLAY_TIMEOUT}ms): ${message}`
            );
          }

          return {status, stderr: stderr ?? ''};
        }
      };

      try {
        cpSync(path.join(FLOOR, 'tapes'), scratchTapes, {recursive: true});

        const current = Object.fromEntries(
          machineryCallFiles(tapes, readRegistry()).map((file) => [
            file,
            checkoutDigest(REPOSITORY, file),
          ])
        );
        const untaped = path.join(scratch, 'labels.json');

        writeFileSync(
          untaped,
          JSON.stringify([
            {
              ...labels[0],
              label: 'real',
              occurrences: [
                {
                  line: 1,
                  run: 'no-such-run',
                  severity: 'Major',
                  step: 'review',
                },
              ],
            },
          ])
        );
        writeDigests(current);

        expect(replay(path.join(FLOOR, 'labels.json')).status).toBe(0);
        expect(replay(untaped).status).toBe(1);

        const [drifted = ''] = Object.keys(current);

        writeDigests({...current, [drifted]: contentDigest('older\n')});

        const result = replay(path.join(FLOOR, 'labels.json'));

        expect(result.status).toBe(1);
        expect(result.stderr).toContain(drifted);
        expect(result.stderr).toContain('build-tapes.ts');
        // The committed tapes carry no security trace, so both forms print.
        expect(result.stderr).toContain('committed tapes:');
        expect(result.stderr).toContain('security tapes:');

        expect(scripts.length).toBeGreaterThan(0);
        writeDigests(current, scripts.slice(1));

        const scriptResult = replay(path.join(FLOOR, 'labels.json'));

        expect(scriptResult.status).toBe(1);
        expect(scriptResult.stderr).toContain('1 inline tier-plan script');
      } finally {
        rmSync(scratch, {force: true, recursive: true});
      }
    },
    5 * REPLAY_TIMEOUT
  );

  // A loop run narrows only from a loop seed, as the live driver plans it; a
  // specialist run over the same specialist seed narrows.
  test('a loop run over a specialist seed replays full', () => {
    const tape = tapeOf(4164, 3);

    expect(
      replayRun({...tape, route: 'specialist'}, 'driver', REPOSITORY).plan.tier
    ).toBe('delta');
    expect(
      replayRun({...tape, route: 'loop'}, 'driver', REPOSITORY).plan.tier
    ).toBe('full');
  });

  test('a tape missing an answer reports the question instead of guessing', () => {
    const {dropKey, tape} = withFirstCallDropped();
    const replayed = replayRun(tape, 'driver', REPOSITORY);

    expect(replayed.missing).toContain(`run ${dropKey}`);
  });
});
