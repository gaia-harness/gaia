import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {AuditStop} from '../model.js';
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

/** One fix of the default finding that also changes `other`. */
const fixAlso = (other: string) => {
  const world = newWorld({headFiles: HEAD_FILES});
  const effects = worldEffects(world);

  effects.files.set(
    NEIGHBOURS,
    JSON.stringify({
      neighbours: [{file: 'wiki/Described.md', line: 1, text: 'sibling'}],
      truncated: false,
    })
  );
  const changes = ['src/a.ts', other];
  const {call} = scriptedCalls([
    fixer(world, effects, {
      changes,
      entries: [{changed_paths: changes, disposition: 'fixed'}],
    }),
  ]);
  const context = flowContext(effects, call, {neighboursFile: NEIGHBOURS});
  const target = finding();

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
    ['a wiki page that neither names nor describes it', 'wiki/Unrelated.md'],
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
});
