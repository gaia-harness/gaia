import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PR_BODY_FILE} from '../../audit/state.js';
import {runTypeScript} from '../../util/run-typescript-fixture.js';
import {loadMachineryDigests, loadTapes} from '../load.js';
import {inlineScriptDigests, replayRun} from '../replay.js';
import {securityRunsOf} from '../run-table.js';
import {scoreRule} from '../score.js';
import type {LabelRow} from '../score.js';
import {securityTraces} from '../tape.js';
import type {RunTape} from '../tape.js';

// A fixture repository whose base commit carries just enough machinery for
// the tier plan to narrow: the real path classes, a scoped review prompt, an
// enforcement list, and a protected-path library that protects nothing.
const REAL_PATH_CLASSES = path.resolve(
  import.meta.dirname,
  '../../../../audit/path-classes.json'
);
const REAL_BUNDLE_CHECK = path.resolve(
  import.meta.dirname,
  '../../../../scripts/verify-cli-bundle-fresh.sh'
);
const BUILD_TAPES = path.resolve(import.meta.dirname, '../build-tapes.ts');
const REPLAY_CLI = path.resolve(import.meta.dirname, '../replay-cli.ts');
// The maintainer's own git settings (signing, attributes, hooks) must not
// reach the fixture or the recorder.
const FIXTURE_ENVIRONMENT = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const functionText = (name: string, body: string): string =>
  [
    `export const ${name} = (): number => {`,
    `  const value = ${body};`,
    ...Array.from({length: 8}, (_, index) => `  // filler ${index}`),
    '  return value;',
    '};',
    '',
  ].join('\n');

let scratch = '';
let repository = '';
const heads: string[] = [];

const git = (...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=fixture',
      '-c',
      'user.email=fixture@example.com',
      ...args,
    ],
    {cwd: repository, encoding: 'utf8', env: FIXTURE_ENVIRONMENT}
  ).trim();

const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(repository, file)), {recursive: true});
  writeFileSync(path.join(repository, file), text);
};

const commit = (message: string): string => {
  git('add', '-A');
  git('commit', '-q', '-m', message);

  return git('rev-parse', 'HEAD');
};

const writeBundles = (source: string, bundle = source): void => {
  write('.gaia/cli/source.txt', source);
  write('.gaia/cli/gaia', bundle);
  write('.gaia/cli/gaia-maintainer', bundle);
};

type RunFields = Record<string, unknown>;

// Each recording is killed at this. A test gets the sum for the recordings it
// starts plus one more for its own work, so under load a recording fails by its
// own bound, naming the cause, rather than by the test's.
const RECORDING_TIMEOUT = 50_000;

/** The time limit of a test that starts at most `count` recordings. */
const recordings = (count: number): number => (count + 1) * RECORDING_TIMEOUT;

/** A specialist run on the fixture's `n`th head, with `fields` in place of its own. */
const runRow = (n: number, fields: RunFields = {}): RunFields => ({
  base: heads[0],
  end: `2026-12-0${n}T00:00:00.000Z`,
  fixes: [],
  head: heads[n],
  n,
  pr: 7,
  request: 'specialist',
  route: 'specialist',
  run: `run-${n}`,
  standing: [],
  tier: [['delta']],
  verdict: 'parked',
  ...fields,
});

const makeFolder = (): string => mkdtempSync(path.join(scratch, 'tapes-'));

/**
 * Records tapes of `runs` into `out` through the build-tapes command, with a
 * findings table only when `securityRuns` is given, as the local security half
 * records them, and with `toolFolder` searched for commands first.
 */
const build = (
  runs: readonly RunFields[],
  {
    out = makeFolder(),
    securityRuns,
    toolFolder,
  }: {
    out?: string;
    securityRuns?: readonly string[];
    toolFolder?: string;
  } = {}
): RunTape[] => {
  const inputs = mkdtempSync(path.join(scratch, 'inputs-'));
  const runsFile = path.join(inputs, 'runs.json');
  const findingsFile = path.join(inputs, 'findings.json');

  writeFileSync(runsFile, JSON.stringify(runs));
  writeFileSync(
    findingsFile,
    JSON.stringify((securityRuns ?? []).map((run) => ({run, security: true})))
  );
  // Bounded inside each test's timeout, so a hung recording is killed and
  // fails here rather than outliving the test. A killed recording never
  // removes its temporary folders, so they go under the scratch folder this
  // suite removes.
  runTypeScript(
    BUILD_TAPES,
    [
      '--runs',
      runsFile,
      '--repository',
      repository,
      '--machinery',
      heads[0] ?? '',
      '--out',
      out,
      ...(securityRuns === undefined ? [] : ['--findings', findingsFile]),
    ],
    {
      env: {
        ...FIXTURE_ENVIRONMENT,
        PATH: [toolFolder, process.env.PATH]
          .filter((entry) => entry !== undefined)
          .join(path.delimiter),
        TMPDIR: scratch,
      },
      stdio: 'pipe',
      timeout: RECORDING_TIMEOUT,
    }
  );

  return loadTapes(out);
};

let plain: undefined | {out: string; tapes: RunTape[]};

/** The tapes of two runs with nothing set, recorded once for the tests that only read them. */
const plainTapes = (): {out: string; tapes: RunTape[]} => {
  if (plain === undefined) {
    const out = makeFolder();

    plain = {out, tapes: build([runRow(1), runRow(2)], {out})};
  }

  return plain;
};

const score = (tapes: readonly RunTape[], rows: readonly LabelRow[]) =>
  scoreRule('driver', {machinery: repository, rows, tapes});

/** The tier of a run asked for as `request`, after one on `seedRoute`. */
const tierOf = (seedRoute: string, request: string): string[] =>
  build([
    runRow(1, {request: seedRoute, route: seedRoute}),
    runRow(2, {request, route: 'specialist'}),
  ]).map((tape) => replayRun(tape, 'driver', repository).plan.tier);

const row = (
  id: string,
  line: number,
  {
    file = 'src/a.ts',
    handedOn,
    label = 'real',
    run = 'run-2',
    status = 'agreed',
    step = 'first-review',
  }: Partial<Pick<LabelRow, 'file' | 'label' | 'status'>> & {
    handedOn?: string;
    run?: string;
    step?: string;
  } = {}
): LabelRow => ({
  file,
  id,
  label,
  occurrences: [{handedOn, line, run, severity: 'Major', step}],
  pr: 7,
  status,
});

beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'record-tapes-test-'));
  repository = path.join(scratch, 'repository');
  mkdirSync(repository);
  git('init', '-q');
  write(
    '.gaia/audit/path-classes.json',
    readFileSync(REAL_PATH_CLASSES, 'utf8')
  );
  write('.gaia/audit/prompts/review-delta.md', 'Review only the changes.\n');
  write(
    '.gaia/scripts/audit-fix-verify-state-lib.sh',
    "ENFORCEMENT_PATHS=(\n'.claude/hooks/guard.sh'\n)\n"
  );
  write(
    '.gaia/scripts/autonomy-lib.sh',
    'autonomy_protected_globs() { :; }\nautonomy_protected_match() { [ "$1" = .gaia/cli/gaia ]; }\n'
  );
  write(
    '.gaia/scripts/verify-cli-bundle-fresh.sh',
    readFileSync(REAL_BUNDLE_CHECK, 'utf8')
  );
  // Builds in place, as heads from before the build had its own folder do.
  write(
    '.gaia/cli/package.json',
    JSON.stringify({
      scripts: {
        bundle: 'cp source.txt gaia && cp source.txt gaia-maintainer',
      },
    })
  );
  writeBundles('one');
  write('.gaia/autonomy-protected-paths.json', '{}\n');
  write('.gitattributes', 'src/generated.* linguist-generated\n');
  write('src/a.ts', `${functionText('one', '1')}\n${functionText('two', '2')}`);
  write('src/late.ts', functionText('late', '1'));
  heads.push(commit('base'));
  write(
    'src/a.ts',
    `${functionText('one', '10')}\n${functionText('two', '2')}`
  );
  heads.push(commit('first run'));
  write(
    'src/a.ts',
    `${functionText('one', '10')}\n${functionText('two', '20')}`
  );
  heads.push(commit('second run'));
  // A NUL byte makes git read a file as binary.
  write('src/generated.bin', 'generated\0');
  write('src/generated.txt', 'generated\n');
  heads.push(commit('third run'));
  write('src/asset.bin', 'asset\0');
  heads.push(commit('fourth run'));
  write(
    'src/a.ts',
    `${functionText('one', '100')}\n${functionText('two', '20')}`
  );
  heads.push(commit('a fix before the second review'));
  writeBundles('two');
  heads.push(commit('a rebuilt bundle'));
  writeBundles('three', 'stale');
  heads.push(commit('a stale bundle'));
  write('docs/notes.md', 'Notes.\n');
  heads.push(commit('a prose change'));
});

afterAll(() => {
  rmSync(scratch, {force: true, recursive: true});
});

// Recording clones the fixture and runs every git call the tier plan makes.
describe('recording the replay tapes', {timeout: recordings(1)}, () => {
  test('a tape built with no security history replays a delta that reviews only the changed function', () => {
    const {out, tapes} = plainTapes();
    const [tape] = tapes;

    expect(tapes.map(({n, pr}) => `${pr}-${n}`)).toEqual(['7-2']);
    expect(tape === undefined ? ['no tape'] : securityTraces(tape)).toEqual([]);

    const replayed =
      tape === undefined ? undefined : replayRun(tape, 'driver', repository);

    expect(replayed?.missing).toEqual([]);
    expect(replayed?.plan.tier).toBe('delta');

    // The inline scripts the plan ran while recording are the ones it runs
    // on replay, so the local drift check starts clean.
    const {scripts} = loadMachineryDigests(out);

    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts).toEqual(inlineScriptDigests(tapes, repository));

    const {dropped, unscored} = score(tapes, [
      row('in-changed-function', 16),
      row('in-unchanged-function', 3),
      row('disputed-as-not-real', 3, {label: 'not-real', status: 'disputed'}),
      row('agreed-not-real', 3, {label: 'not-real'}),
      // A fix review raises its findings whatever the tier rule.
      row('raised-by-a-fix-review', 3, {step: 'fix-review-1'}),
    ]);

    expect(dropped).toEqual(['in-unchanged-function', 'disputed-as-not-real']);
    expect(unscored).toEqual(['raised-by-a-fix-review']);
  });

  test('a binary file the driver shows widens the replayed delta to full; a generated one does not, and its lines go unreviewed', () => {
    const tapes = build([1, 2, 3, 4].map((n) => runRow(n)));
    const plans = Object.fromEntries(
      tapes.map((tape) => [
        tape.run,
        replayRun(tape, 'driver', repository).plan.tier,
      ])
    );

    expect(plans).toEqual({
      'run-2': 'delta',
      'run-3': 'delta',
      'run-4': 'full',
    });
    // The driver lists a generated file by name only.
    expect(
      score(tapes, [
        row('in-generated', 1, {file: 'src/generated.txt', run: 'run-3'}),
      ]).dropped
    ).toEqual(['in-generated']);
  });

  test("a tape built with a run's security finding plans full and shows the traces a committed tape must not", () => {
    const [tape] = build([runRow(1), runRow(2)], {securityRuns: ['run-1']});

    expect(
      tape === undefined ? undefined : (
        replayRun(tape, 'driver', repository).plan.tier
      )
    ).toBe('full');
    expect(tape?.recordedTier).toBe('delta');
    expect(tape === undefined ? [] : securityTraces(tape)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('security-seen'),
        "the live driver's tier",
      ])
    );
  });

  test('a finding is credited to the plan that hands it on, and a different finding on its line is not', () => {
    const tapes = build([
      runRow(1, {
        standing: [
          ['Major', 'src/a.ts', 3],
          ['Major', PR_BODY_FILE, null],
        ],
      }),
      runRow(2),
    ]);
    const {dropped, handedOn} = score(tapes, [
      row('repeats-the-earlier-one', 3, {handedOn: 'run-1#0'}),
      row('another-defect-on-that-line', 3),
      row('names-no-standing-finding', 3, {handedOn: 'run-1#2'}),
      row('repeats-one-on-the-body', 3, {
        file: PR_BODY_FILE,
        handedOn: 'run-1#1',
      }),
    ]);

    expect(handedOn).toEqual(['repeats-the-earlier-one']);
    expect(dropped).toEqual([
      'another-defect-on-that-line',
      'names-no-standing-finding',
      'repeats-one-on-the-body',
    ]);
  });

  test(
    'a pull request review narrows to the changes since the last one, unless there was none or the run holds a security finding',
    {timeout: recordings(3)},
    () => {
      const rows = [
        row('in-changed-function', 16, {step: 'pr-review'}),
        row('in-unchanged-function', 3, {step: 'pr-review-2'}),
        row('found-on-a-rerun', 3, {step: 'pr-review-1-rerun'}),
        row('handed-to-the-first-review-only', 3, {
          handedOn: 'run-1#0',
          step: 'pr-review',
        }),
        row('on-the-body', 3, {file: PR_BODY_FILE, step: 'pr-review'}),
      ];
      const first = runRow(1, {
        prReviewHead: heads[1],
        standing: [['Major', 'src/a.ts', 3]],
      });
      const second = runRow(2, {prReviewHead: heads[2]});

      const droppedFrom = (tapes: readonly RunTape[]): string[] => {
        const {dropped, missing} = score(tapes, rows);

        expect(missing).toEqual([]);

        return dropped;
      };

      expect(droppedFrom(build([first, second]))).toEqual([
        'in-unchanged-function',
        'found-on-a-rerun',
        'handed-to-the-first-review-only',
      ]);
      expect(droppedFrom(build([runRow(1), second]))).toEqual([]);
      expect(
        droppedFrom(build([first, second], {securityRuns: ['run-2']}))
      ).toEqual([]);
    }
  );

  test('a pull request review shows a file a commit put back after a catch-up', () => {
    git('checkout', '-q', '-b', 'base-moves', heads[0] ?? '');
    write('src/late.ts', functionText('late', '2'));

    const base = commit('the base branch changes a file');

    git('checkout', '-q', '-b', 'puts-back', heads[1] ?? '');
    git('merge', '-q', '--no-edit', base);
    write('src/late.ts', functionText('late', '1'));
    write(
      'src/a.ts',
      `${functionText('one', '10')}\n${functionText('two', '20')}`
    );

    const head = commit('put it back');
    const tapes = build([
      runRow(1, {prReviewHead: heads[1]}),
      runRow(2, {base, head, prReviewHead: head}),
    ]);

    expect(
      score(tapes, [
        row('put-back', 3, {file: 'src/late.ts', step: 'pr-review'}),
        row('in-changed-function', 16, {step: 'pr-review'}),
        row('in-unchanged-function', 3, {step: 'pr-review'}),
      ])
    ).toMatchObject({dropped: ['in-unchanged-function'], missing: []});
  });

  test('no review counts as reading a line under a prose plan, the second pull request review included', () => {
    const tapes = build([
      runRow(7, {verdict: 'clean'}),
      runRow(8, {request: 'default', route: 'default'}),
    ]);

    expect(
      tapes.map((tape) => replayRun(tape, 'driver', repository).plan.tier)
    ).toEqual(['full', 'prose']);
    expect(
      score(tapes, [
        row('first-review', 3, {run: 'run-8'}),
        row('second-pr-review', 3, {run: 'run-8', step: 'pr-review-whole'}),
        row('its-rerun', 3, {run: 'run-8', step: 'pr-review-whole-1-rerun'}),
      ]).dropped
    ).toEqual(['first-review', 'second-pr-review', 'its-rerun']);
  });

  test(
    "an escalated run's second review is scored at the head it read, and in full over a seed no specialist read",
    {timeout: recordings(2)},
    () => {
      const rows = [
        row('fixed-before-the-second-review', 3, {step: 'review'}),
        row('first-review-never-saw-it', 3),
        row('outside-the-delta', 1, {file: 'src/other.ts', step: 'review'}),
      ];
      const escalated = runRow(2, {
        escalatedHead: heads[5],
        request: 'default',
      });
      const seeds = ['specialist', 'default'].map((route) =>
        build([runRow(1, {request: route, route}), escalated])
      );

      expect(seeds.map((tapes) => score(tapes, rows).missing)).toEqual([
        [],
        [],
      ]);
      expect(seeds.map((tapes) => score(tapes, rows).dropped)).toEqual([
        ['first-review-never-saw-it', 'outside-the-delta'],
        ['first-review-never-saw-it'],
      ]);
    }
  );

  test("neither narrowed review of an escalated run shows a file today's plan leaves out, though the tape holds its lines", () => {
    const [tape] = build([
      runRow(1, {request: 'specialist', route: 'specialist'}),
      runRow(2, {escalatedHead: heads[5], request: 'default'}),
    ]) as [RunTape];
    const scopes = tape.rules.driver?.scopes;

    for (const scope of [scopes?.review, scopes?.escalated]) {
      if (scope !== undefined) scope.ranges['src/left-out.ts'] = [[1, 9]];
    }

    expect(
      score(
        [tape],
        ['first-review', 'review'].map((step) =>
          row(step, 3, {file: 'src/left-out.ts', step})
        )
      ).dropped
    ).toEqual(['first-review', 'review']);
  });

  test(
    'a run is planned from the audit it was asked for, not the route it ended on',
    {timeout: recordings(3)},
    () => {
      expect(tierOf('default', 'default')).toEqual(['delta']);
      expect(tierOf('default', 'specialist')).toEqual(['full']);
    }
  );

  test(
    'an escalated run that stopped before its specialist review finished is not a run to start from, and shows no security trace',
    {timeout: recordings(2)},
    () => {
      const runs = [
        runRow(1, {request: 'default', route: 'specialist'}),
        runRow(2),
      ];
      const [tape] = build(runs) as [RunTape];

      expect(replayRun(tape, 'driver', repository)).toMatchObject({
        missing: [],
        plan: {tier: 'full'},
      });
      expect(securityTraces({...tape, recordedTier: undefined})).toEqual([]);

      // The same run with a security finding still shows its own trace.
      const [traced] = build(runs, {securityRuns: ['run-1']}) as [RunTape];

      expect(securityTraces(traced)).toContainEqual(
        expect.stringContaining('security-seen')
      );
    }
  );

  test(
    'a recording replaces the whole tape set, and one that fails leaves it alone',
    {timeout: recordings(2)},
    () => {
      const out = makeFolder();

      writeFileSync(path.join(out, '9-9.json.gz'), 'stale');
      writeFileSync(path.join(out, 'notes.md'), 'not a tape');

      expect(() =>
        build([runRow(1), runRow(2), runRow(3, {head: 'f'.repeat(40)})], {out})
      ).toThrow(/f{40}/);
      expect(readdirSync(out)).toEqual(['9-9.json.gz', 'notes.md']);

      build([runRow(1), runRow(2)], {out});

      expect(readdirSync(out)).toEqual([
        '7-2.json.gz',
        'machinery.json',
        'notes.md',
      ]);
    }
  );

  test(
    'a standing finding on an unknown name is refused, and one on the pull request body is not',
    {timeout: recordings(2)},
    () => {
      expect(() =>
        build([runRow(1, {standing: [['Minor', 'PR-body', 0]]}), runRow(2)])
      ).toThrow(/run-1 .*"PR-body"/);
      expect(() =>
        build([runRow(1, {standing: [['Minor', PR_BODY_FILE, 0]]}), runRow(2)])
      ).not.toThrow();
    }
  );

  test('a head whose bundle command cannot build outside the checkout is still taped by whether its bundle is fresh', () => {
    const toolFolder = mkdtempSync(path.join(scratch, 'fake-pnpm-'));

    // Installs nothing, and runs the checkout's own bundle command.
    writeFileSync(
      path.join(toolFolder, 'pnpm'),
      `#!/bin/bash
[ "\${!#}" = bundle ] || exit 0
cd .gaia/cli && sh -c "$(node -p 'require("./package.json").scripts.bundle')"
`,
      {mode: 0o755}
    );

    const tapes = build([runRow(5, {n: 1}), runRow(6), runRow(7)], {
      toolFolder,
    });

    expect(
      tapes.map((tape) => [
        tape.run,
        replayRun(tape, 'driver', repository).plan.tier,
      ])
    ).toEqual([
      ['run-6', 'delta'],
      ['run-7', 'full'],
    ]);
  });

  test('a git too old for the attribute-source options is named as the cause', () => {
    const toolFolder = mkdtempSync(path.join(scratch, 'old-git-'));

    writeFileSync(
      path.join(toolFolder, 'git'),
      `#!/bin/bash
for argument in "$@"; do
  case "$argument" in --source | --attr-source=*) exit 129 ;; esac
done
PATH=\${PATH#*:} exec git "$@"
`,
      {mode: 0o755}
    );

    expect(() => build([runRow(1), runRow(2)], {toolFolder})).toThrow(
      /upgrade to git 2\.41/
    );
  });

  test('a record a later driver wrote still shows its run was left unreviewed, and one that cannot be read is reported', () => {
    const [tape] = plainTapes().tapes as [RunTape];
    const recordFile =
      Object.keys(tape.rules.driver?.reads ?? {}).find((file) =>
        file.includes('/record-')
      ) ?? '';
    const tracesWith = (record: string): string[] =>
      securityTraces({
        ...tape,
        rules: {driver: {calls: {}, reads: {[recordFile]: record}}},
      });

    expect(tracesWith('{"reviewed": true, "later": 1}')).toEqual([]);
    expect(tracesWith('{"reviewed": false, "later": 1}')).toEqual([
      `an unreviewed record at ${recordFile}`,
    ]);
    expect(tracesWith('{"later": 1}')).toEqual([
      `an unreadable record at ${recordFile}`,
    ]);
  });

  test('the replay command exits 0 only when the drops are exactly the accepted ones', () => {
    const {out} = plainTapes();
    const labelFile = path.join(scratch, 'labels.json');

    writeFileSync(labelFile, JSON.stringify([row('dropped', 3)]));

    const exitWith = (accepted: readonly string[] | undefined): unknown => {
      const baselineFile = path.join(scratch, 'baseline.json');

      writeFileSync(
        baselineFile,
        JSON.stringify({driver: accepted, 'post-fix-anchor': []})
      );

      try {
        runTypeScript(
          REPLAY_CLI,
          [
            '--tapes',
            out,
            '--labels',
            labelFile,
            '--machinery',
            repository,
            ...(accepted === undefined ? [] : ['--baseline', baselineFile]),
          ],
          {stdio: 'pipe'}
        );

        return 0;
      } catch (error) {
        return (error as {status?: unknown}).status;
      }
    };

    expect(exitWith(['dropped'])).toBe(0);
    expect(exitWith(undefined)).toBe(1);
    expect(exitWith(['dropped', 'no-longer-dropped'])).toBe(1);
  });

  test('a security flag spelled any other way fails the findings table parse', () => {
    expect(securityRunsOf([{run: 'a', security: 'True'}])).toEqual(
      new Set(['a'])
    );
    expect(() => securityRunsOf([{run: 'a', security: 'true'}])).toThrow(
      /security/
    );
  });
});
