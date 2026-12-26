import {runFix} from '../fix.js';
import type {Finding} from '../state.js';
import type {World} from './fix-world.js';
import {fixer, flowContext, scriptedCalls, worldEffects} from './fix-world.js';

export const HEAD_FILES = {
  'src/a.ts': 'export const oldName = 1;\n',
  'src/b.ts': "import {oldName} from './a.js';\n",
  'src/d.ts': '// reads oldName from the config\n',
};

export type Entries = NonNullable<
  NonNullable<Parameters<typeof fixer>[2]>['entries']
>;

/** One fix round on `target`, whose fixer changes `changes`; `held` are the run's findings beforehand. */
export const fixOnce = (
  world: World,
  {
    changes,
    entries,
    held = [],
    target,
  }: {changes: string[]; entries?: Entries; held?: Finding[]; target: Finding}
) => {
  const effects = worldEffects(world);

  effects.files.set('/tree/src/a.ts', 'export const newName = 1;\n');
  const {call, specs} = scriptedCalls([
    fixer(world, effects, {changes, entries}),
  ]);
  const context = flowContext(effects, call);

  context.state.findings.push(...held);

  return {context, effects, run: runFix(context, 'round-1', [target]), specs};
};
