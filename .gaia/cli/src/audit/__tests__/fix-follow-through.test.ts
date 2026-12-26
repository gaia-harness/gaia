import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runFix} from '../fix.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

// `src/a.ts` holds the finding; `src/b.ts` is its direct caller.
const HEAD_FILES = {
  'src/a.ts': 'export const parse = 1;\n',
  'src/b.test.ts': "import {run} from './b.js';\n",
  'src/b.ts': "import {parse} from './a.js';\nexport const run = parse;\n",
  'src/c.test.ts': "import {other} from './c.js';\n",
  'src/c.ts': 'export const other = 2;\n',
  'wiki/Cited.md': 'The parser lives in `a.ts`.\n',
  'wiki/Described.md': 'A sibling is recorded for follow-up.\n',
  'wiki/Unrelated.md': 'Nothing about the parser.\n',
};

const NEIGHBOURS = `${AUDIT}/neighbours.json`;

// The same shapes in an app that imports its caller through `~/`, under a
// finding in a file whose basename many folders share.
const APP_FILES = {
  'apps/web/app/routes/b.test.tsx': "import B from '~/routes/b';\n",
  'apps/web/app/routes/b.tsx': "import {a} from '~/services/a';\n",
  'apps/web/app/services/a.ts': 'export const a = 1;\n',
  'apps/web/app/services/index.ts': 'export const all = 1;\n',
  'wiki/Folder.md': 'See `services/index.ts`.\n',
  'wiki/Router.md': 'Each route has an `index.ts`.\n',
};

/** One fix of `target` that also changes `other`. */
const fixAlso = (
  other: string,
  {
    headFiles = HEAD_FILES,
    target = finding(),
    unreadable = [],
  }: {
    headFiles?: Record<string, string>;
    target?: ReturnType<typeof finding>;
    unreadable?: string[];
  } = {}
) => {
  const world = newWorld({headFiles, unreadable});
  const effects = worldEffects(world);

  effects.files.set(
    NEIGHBOURS,
    JSON.stringify({
      // `parse` is a name the finding's file holds; `loggingFlag` is one only
      // another part of the pull request's diff holds.
      neighbours: [
        {file: 'wiki/Described.md', line: 1, literals: ['parse'], text: 'x'},
        {
          file: 'wiki/Unrelated.md',
          line: 1,
          literals: ['loggingFlag'],
          text: 'x',
        },
      ],
      truncated: false,
    })
  );
  const changes = [target.file, other];
  const {call} = scriptedCalls([
    fixer(world, effects, {
      changes,
      entries: [{changed_paths: changes, disposition: 'fixed'}],
    }),
  ]);
  const context = flowContext(effects, call, {neighboursFile: NEIGHBOURS});

  return {run: runFix(context, 'round-1', [target]), target};
};

describe('the follow-through a fix may make', () => {
  test.each([
    ['a wiki page that names the changed file', 'wiki/Cited.md'],
    ['a wiki page the neighbours listing holds', 'wiki/Described.md'],
    ['a test that imports a direct caller', 'src/b.test.ts'],
  ])('a fix that also changes %s commits', async (_kind, other) => {
    const {run, target} = fixAlso(other);

    await expect(run).resolves.toMatchObject({isCommitted: true});
    expect(target.outcome).toBe('fixed');
  });

  test.each([
    [
      'a wiki page listed only for an unrelated part of the diff',
      'wiki/Unrelated.md',
    ],
    ['a test of an unrelated module', 'src/c.test.ts'],
  ])(
    'a fix that also changes %s parks scope-exceeded',
    async (_kind, other) => {
      const {run, target} = fixAlso(other);
      const stop = await run.catch((error: unknown) => error);

      expect(stop).toBeInstanceOf(AuditStop);
      expect((stop as AuditStop).message).toContain(`changed ${other}`);
      expect(target.outcome).toBe('scope-exceeded');
    }
  );

  test('a wiki page naming another file of the same basename parks', async () => {
    const {run, target} = fixAlso('wiki/Other.md', {
      headFiles: {
        ...HEAD_FILES,
        'src/init/a.ts': '',
        'wiki/Other.md': 'See `src/init/a.ts`.\n',
      },
    });

    await run.catch(() => {});
    expect(target.outcome).toBe('scope-exceeded');
  });

  test('a fix that also changes a test importing a caller through ~/ commits', async () => {
    const {run} = fixAlso('apps/web/app/routes/b.test.tsx', {
      headFiles: APP_FILES,
      target: finding({file: 'apps/web/app/services/a.ts'}),
    });

    await expect(run).resolves.toMatchObject({isCommitted: true});
  });

  test.each([
    ['its folder and name commits', 'wiki/Folder.md', 'fixed'],
    ['only a shared basename parks', 'wiki/Router.md', 'scope-exceeded'],
  ])('a wiki page holding %s', async (_kind, page, outcome) => {
    const {run, target} = fixAlso(page, {
      headFiles: APP_FILES,
      target: finding({file: 'apps/web/app/services/index.ts'}),
    });

    await run.catch(() => {});
    expect(target.outcome).toBe(outcome);
  });

  test('a file git cannot read abandons the fix and marks no scope park', async () => {
    const {run, target} = fixAlso('src/b.ts', {unreadable: ['src/b.ts']});

    await expect(run).resolves.toMatchObject({
      abandoned: {message: expect.stringContaining('could not read')},
      isCommitted: false,
    });
    expect(target.outcome).not.toBe('scope-exceeded');
  });
});
