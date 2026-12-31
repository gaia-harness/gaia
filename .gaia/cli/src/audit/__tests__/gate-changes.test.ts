/** Which checks a fix still needs once the proof says what in it is code. */
import {describe, expect, test} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {selectCodeChanges} from '../comment-only.js';
import {realEffects} from '../effects.js';
import {
  forgetPassedHead,
  hasCodeChange,
  startFromPassedHead,
} from '../gate-changes.js';
import {lintStep, runGate} from '../gate.js';
import {markSuiteOwed, owedCommit} from '../suite-owed.js';
import {ok} from './fake-effects.js';
import {
  flowContext,
  newWorld,
  ranGateSteps,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {git, write} from './gate-manifest-repo.js';
import {gateIn} from './gate-world.js';

/** A fix gate over `src/a.ts`, whose text before is one comment and one call. */
const fixGate = (after: string) => {
  const gate = gateIn(['src/a.ts']);
  const {effects} = gate;
  const {files, run} = effects;

  files.set('/tree/src/a.ts', after);
  effects.run = (command, args, options) =>
    args.includes('HEAD:src/a.ts') ?
      ok('// Adds one\nadd(1);\n')
    : run(command, args, options);

  return gate;
};

/** The final steps a second run takes, for a fix to `file` made after the first. */
const secondRun = async ({
  after,
  file,
  firstExit = 0,
}: {
  after: string;
  file: string;
  firstExit?: number;
}): Promise<string[]> => {
  const {context, effects, world} = gateIn([], {
    auditChanged: ['src/a.ts'],
    gate: {build: [firstExit]},
  });
  const {run} = effects;

  effects.run = (command, args, options) => {
    if (args.includes('head-1:src/a.ts')) return ok('// a\nadd(1);\n');
    if (args.includes('HEAD:src/a.ts')) return ok(after);

    return run(command, args, options);
  };

  await runGate(context, 'final', 'final-1');
  world.fixChanged = [file];
  world.head = 'head-2';
  world.runs = [];
  await runGate(context, 'final', 'final-2');

  return ranGateSteps(world);
};

describe('the fix tier', () => {
  test.each([
    ['only a comment', 'add(1);\n', ['lint', 'value-sets']],
    [
      'a comment and one line of code',
      'add(2);\n',
      ['lint', 'value-sets', 'typecheck', 'knip', 'unit'],
    ],
  ])(
    'a fix that changes %s runs only the steps it needs',
    async (_what, after, ran) => {
      const {context, world} = fixGate(after);

      await runGate(context, 'fix', 'fix-1-1');

      expect(ranGateSteps(world)).toEqual(ran);
    }
  );

  test.each(['src/__fixtures__/a.json', 'src/__fixtures__/a.md'])(
    'a comment fix that also changes %s runs the steps that run code',
    async (file) => {
      const {context, world} = fixGate('add(1);\n');
      world.changed = ['src/a.ts', file];

      await runGate(context, 'fix', 'fix-1-1');

      expect(ranGateSteps(world)).toContain('unit');
    }
  );

  test.each([
    ['a comment fix', 'add(1);\n', false],
    ['a code fix', 'add(2);\n', true],
  ])(
    'after %s the rebuilt CLI bundle runs the unit suite only for code',
    async (_what, after, isRun) => {
      const source = '.gaia/cli/src/a.ts';
      const {context, effects, world} = gateIn([source, '.gaia/cli/gaia'], {
        isMaintainerRepo: true,
      });
      const {files, run} = effects;

      world.generated = {'.gaia/cli/gaia': 'set'};
      files.set(`/tree/${source}`, after);
      effects.run = (command, args, options) =>
        args.includes(`HEAD:${source}`) ?
          ok('// Adds one\nadd(1);\n')
        : run(command, args, options);

      await runGate(context, 'fix', 'fix-1-1');

      expect(ranGateSteps(world).includes('unit')).toBe(isRun);
    }
  );

  test('a fix to a data file alone runs the unit suite', async () => {
    const {context, world} = gateIn(['src/__fixtures__/a.json']);

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toEqual([
      'value-sets',
      'typecheck',
      'knip',
      'unit',
    ]);
  });

  test('a lint that rewrites its code brings back the steps that run code', async () => {
    const {context, effects, world} = fixGate('add(1);\n');
    const {files, runAsync} = effects;

    effects.runAsync = async (command, args, options) => {
      if (args.includes(lintStep.args[0] ?? '')) {
        files.set('/tree/src/a.ts', 'add(2);\n');
      }

      return runAsync(command, args, options);
    };

    await runGate(context, 'fix', 'fix-1-1');

    expect(ranGateSteps(world)).toContain('unit');
  });
});

describe('the final tier after an earlier run of it', () => {
  const ALL = ['e2e', 'dev-smoke', 'build'];

  test.each([
    ['docs', {after: '', file: 'wiki/a.md'}, []],
    ['a comment', {after: 'add(1);\n', file: 'src/a.ts'}, []],
    ['code', {after: 'add(2);\n', file: 'src/a.ts'}, ALL],
    ['a web manifest', {after: '', file: 'public/site.webmanifest'}, ALL],
    ['a hook', {after: '', file: '.claude/hooks/a.sh'}, []],
    [
      'a script the dev smoke test sources',
      {after: '', file: '.gaia/scripts/server-process-lib.sh'},
      ALL,
    ],
    [
      'a hook library the dev smoke test sources',
      {after: '', file: '.claude/hooks/lib/gaia-packages.sh'},
      ALL,
    ],
    [
      'docs after a first run that failed',
      {after: '', file: 'wiki/a.md', firstExit: 1},
      ALL,
    ],
  ])(
    'a later run on a fix to %s runs only the steps it needs',
    async (_what, fix, ran) => {
      expect(await secondRun(fix)).toEqual(ran);
    }
  );
});

test('a code change in a file with a non-ASCII name is a code change', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gate-changes-'));

  try {
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 't@example.com');
    git(root, 'config', 'user.name', 't');
    git(root, 'config', 'commit.gpgsign', 'false');
    write(root, 'src/a.ts', '// Adds one\nadd(1);\n');
    write(root, 'src/café.ts', 'add(1);\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base');
    write(root, 'src/a.ts', 'add(1);\n');
    write(root, 'src/café.ts', 'add(2);\n');

    const context = flowContext(
      worldEffects(newWorld()),
      scriptedCalls([]).call,
      {effects: realEffects, root}
    );

    expect(hasCodeChange(context)).toBe(true);
  } finally {
    rmSync(root, {force: true, recursive: true});
  }
});

test('an added file or a changed mode leaves another comment-only file proven', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'gate-changes-'));

  try {
    git(root, 'init', '-q');
    git(root, 'config', 'user.email', 't@example.com');
    git(root, 'config', 'user.name', 't');
    git(root, 'config', 'commit.gpgsign', 'false');
    write(root, 'src/a.ts', '// Adds one\nadd(1);\n');
    write(root, 'src/mode.ts', 'add(1);\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base');
    git(root, 'tag', 'since');
    write(root, 'src/a.ts', 'add(1);\n');
    write(root, 'tests/new.bats', '@test "a" { true; }\n');
    git(root, 'add', '-A');
    git(root, 'update-index', '--chmod=+x', 'src/mode.ts');
    git(root, 'commit', '-qm', 'change');

    const context = flowContext(
      worldEffects(newWorld()),
      scriptedCalls([]).call,
      {effects: realEffects, root}
    );

    const paths = ['src/a.ts', 'src/mode.ts', 'tests/new.bats'];

    expect(
      selectCodeChanges(context, paths, {since: 'since', until: 'HEAD'})
    ).toEqual(['src/mode.ts', 'tests/new.bats']);
  } finally {
    rmSync(root, {force: true, recursive: true});
  }
});

test.each([
  ['its rebuilt text is no code', [], []],
  ['a deleted bundle is code', ['rm', '-q', '-f'], ['.gaia/cli/gaia']],
  [
    'a bundle with another mode is code',
    ['update-index', '--chmod=+x'],
    ['.gaia/cli/gaia'],
  ],
])(
  'beside a comment-only change of its source, %s',
  (_name, change, expected) => {
    const root = mkdtempSync(path.join(tmpdir(), 'gate-changes-'));
    const bundle = '.gaia/cli/gaia';
    const source = '.gaia/cli/src/a.ts';

    try {
      git(root, 'init', '-q');
      git(root, 'config', 'user.email', 't@example.com');
      git(root, 'config', 'user.name', 't');
      git(root, 'config', 'commit.gpgsign', 'false');
      write(root, '.gitattributes', `${bundle} linguist-generated\n`);
      write(root, source, '// Adds one\nadd(1);\n');
      write(root, bundle, '// Adds one\nadd(1);\n');
      git(root, 'add', '-A');
      git(root, 'commit', '-qm', 'base');
      git(root, 'tag', 'since');
      write(root, source, 'add(1);\n');
      write(root, bundle, 'add(1);\n');
      git(root, 'add', '-A');
      if (change.length > 0) git(root, ...change, bundle);
      git(root, 'commit', '-qm', 'change');

      const context = flowContext(
        worldEffects(newWorld()),
        scriptedCalls([]).call,
        {effects: realEffects, root}
      );

      expect(
        selectCodeChanges(context, [bundle, source], {
          since: 'since',
          until: 'HEAD',
        })
      ).toEqual(expected);
    } finally {
      rmSync(root, {force: true, recursive: true});
    }
  }
);

test('a fix that changed only a comment owes no suite', async () => {
  const world = newWorld({fixChanged: ['src/a.ts']});
  const effects = worldEffects(world);
  const {run} = effects;
  const context = flowContext(effects, scriptedCalls([]).call);

  effects.run = (command, args, options) => {
    if (args.includes('head-1:src/a.ts')) return ok('// a\nadd(1);\n');
    if (args.includes('head-2:src/a.ts')) return ok('add(1);\n');

    return run(command, args, options);
  };

  markSuiteOwed(context, {isOwedAgain: false}).name({
    after: 'head-2',
    before: 'head-1',
  });

  expect(owedCommit(context)).toBeUndefined();
});

/** The final steps a run takes for `file`, changed since the head an earlier run passed on. */
const stepsSince = async (file: string, isForgotten = false) => {
  const {context, world} = gateIn([], {auditChanged: ['src/a.ts']});

  world.fixChanged = [file];
  startFromPassedHead(context, 'head-0');
  if (isForgotten) forgetPassedHead(context);
  await runGate(context, 'final', 'follow-up');

  return ranGateSteps(world);
};

describe('a final tier that starts from the head an earlier run passed on', () => {
  test.each(['wiki/.state.json', '.claude/rules/x.json'])(
    'runs no step for a change to %s, which the app is not built from',
    async (file) => {
      expect(await stepsSince(file)).toEqual([]);
    }
  );

  test('runs its steps for app code, and for the whole change once that head is forgotten', async () => {
    expect(await stepsSince('src/b.ts')).toContain('build');
    expect(await stepsSince('wiki/.state.json', true)).toContain('build');
  });
});
