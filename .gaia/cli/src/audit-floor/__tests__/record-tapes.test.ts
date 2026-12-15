import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {loadMachineryDigests, loadTapes} from '../load.js';
import {securityRunsOf} from '../record-tapes.js';
import {inlineScriptDigests, replayRun, scoreRule} from '../replay.js';
import type {LabelRow} from '../replay.js';
import {securityTraces} from '../tape.js';
import type {RunTape} from '../tape.js';

// A fixture repository whose base commit carries just enough machinery for
// the tier plan to narrow: the real path classes, a scoped review prompt, an
// enforcement list, and a protected-path library that protects nothing.
const REAL_PATH_CLASSES = path.resolve(
  import.meta.dirname,
  '../../../../audit/path-classes.json'
);
const TSX_BINARY = path.resolve(
  import.meta.dirname,
  '../../../node_modules/.bin/tsx'
);
const BUILD_TAPES = path.resolve(import.meta.dirname, '../build-tapes.ts');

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
    {cwd: repository, encoding: 'utf8'}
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

const runRow = (n: number): Record<string, unknown> => ({
  base: heads[0],
  end: `2026-12-0${n}T00:00:00.000Z`,
  fixes: [],
  head: heads[n],
  n,
  pr: 7,
  route: ['default'],
  run: `run-${n}`,
  tier: [['delta']],
  verdict: 'parked',
});

// The folder the last build wrote, for its machinery digests.
let builtFolder = '';

/**
 * Records tapes through the build-tapes command, with a findings table only
 * when `securityRuns` is given, as the local security half records them.
 */
const build = (
  securityRuns: readonly string[] | undefined,
  runs: readonly number[] = [1, 2]
): RunTape[] => {
  const out = mkdtempSync(path.join(scratch, 'tapes-'));

  builtFolder = out;
  const runsFile = path.join(out, 'runs-input.json');
  const findingsFile = path.join(out, 'findings-input.json');

  writeFileSync(runsFile, JSON.stringify(runs.map((n) => runRow(n))));
  writeFileSync(
    findingsFile,
    JSON.stringify((securityRuns ?? []).map((run) => ({run, security: true})))
  );
  // Bounded inside the suite's timeout, so a hung recording is killed and
  // fails here rather than outliving the test. A killed recording never
  // removes its temporary folders, so they go under the scratch folder this
  // suite removes.
  execFileSync(
    TSX_BINARY,
    [
      BUILD_TAPES,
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
    {env: {...process.env, TMPDIR: scratch}, timeout: 50_000}
  );

  return loadTapes(out);
};

const row = (
  id: string,
  line: number,
  {
    file = 'src/a.ts',
    run = 'run-2',
    step = 'first-review',
  }: {file?: string; run?: string; step?: string} = {}
): LabelRow => ({
  file,
  id,
  label: 'real',
  occurrences: [{line, run, severity: 'Major', step}],
  pr: 7,
  status: 'agreed',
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
    'autonomy_protected_globs() { :; }\nautonomy_protected_match() { return 1; }\n'
  );
  write('.gaia/autonomy-protected-paths.json', '{}\n');
  write('.gitattributes', 'src/generated.* linguist-generated\n');
  write('src/a.ts', `${functionText('one', '1')}\n${functionText('two', '2')}`);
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
});

afterAll(() => {
  rmSync(scratch, {force: true, recursive: true});
});

// Recording clones the fixture and runs every git call the tier plan makes.
describe('recording the replay tapes', {timeout: 60_000}, () => {
  test('a tape built with no security history replays a delta that reviews only the changed function', () => {
    const tapes = build(undefined);
    const [tape] = tapes;

    expect(tapes.map(({n, pr}) => `${pr}-${n}`)).toEqual(['7-2']);
    expect(tape === undefined ? ['no tape'] : securityTraces(tape)).toEqual([]);

    const replayed =
      tape === undefined ? undefined : replayRun(tape, 'driver', repository);

    expect(replayed?.missing).toEqual([]);
    expect(replayed?.plan.tier).toBe('delta');

    // The inline scripts the plan ran while recording are the ones it runs
    // on replay, so the local drift check starts clean.
    const {scripts} = loadMachineryDigests(builtFolder);

    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts).toEqual(inlineScriptDigests(tapes, repository));

    const score = scoreRule('driver', {
      machinery: repository,
      rows: [
        row('in-changed-function', 16),
        row('in-unchanged-function', 3),
        // A fix review raises its findings whatever the tier rule.
        row('raised-by-a-fix-review', 3, {step: 'fix-review-1'}),
      ],
      tapes,
    });

    expect(score.dropped).toEqual(['in-unchanged-function']);
    expect(score.unscored).toEqual(['raised-by-a-fix-review']);
  });

  test('a binary file the driver shows widens the replayed delta to full; a generated one does not, and its lines go unreviewed', () => {
    const tapes = build(undefined, [1, 2, 3, 4]);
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
      scoreRule('driver', {
        machinery: repository,
        rows: [
          row('in-generated', 1, {file: 'src/generated.txt', run: 'run-3'}),
        ],
        tapes,
      }).dropped
    ).toEqual(['in-generated']);
  });

  test("a tape built with a run's security finding plans full and shows the traces a committed tape must not", () => {
    const [tape] = build(['run-1']);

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

  test('a security flag spelled any other way fails the findings table parse', () => {
    expect(securityRunsOf([{run: 'a', security: 'True'}])).toEqual(
      new Set(['a'])
    );
    expect(() => securityRunsOf([{run: 'a', security: 'true'}])).toThrow(
      /security/
    );
  });
});
