import {expect} from 'vitest';
import {runFix} from '../fix.js';
import {AuditStop} from '../model.js';
import type {World} from './fix-world.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

export const park = async (run: Promise<unknown>): Promise<AuditStop> => {
  const stop = await run.catch((error: unknown) => error);

  expect(stop).toBeInstanceOf(AuditStop);

  return stop as AuditStop;
};

export const HEAD_FILES = {
  'src/a.test.ts': "import {oldName} from './a.js';\n",
  'src/a.ts': 'export const oldName = 1;\n',
  'src/b.ts': "import {oldName} from './a.js';\n",
  'src/c.ts': 'export const unrelated = 2;\n',
  'src/d.ts': '// reads oldName from the config\n',
};

export type Entries = NonNullable<
  NonNullable<Parameters<typeof fixer>[2]>['entries']
>;

/** One fix of `target` whose fixer changes `changes`, against HEAD_FILES. */
export const fixWith = async (
  changes: string[],
  {
    entries,
    isMaintainerRepo = false,
    target = finding(),
    world = newWorld({headFiles: HEAD_FILES}),
  }: {
    entries?: Entries;
    isMaintainerRepo?: boolean;
    target?: ReturnType<typeof finding>;
    world?: World;
  } = {}
) => {
  const effects = worldEffects(world);

  effects.files.set('/tree/src/a.ts', 'export const newName = 1;\n');
  const {call, specs} = scriptedCalls([
    fixer(world, effects, {
      changes,
      entries: entries ?? [{changed_paths: changes, disposition: 'fixed'}],
    }),
  ]);
  const context = flowContext(effects, call, {isMaintainerRepo});
  const run = runFix(context, 'round-1', [target]);

  return {context, effects, run, specs, target, world};
};
