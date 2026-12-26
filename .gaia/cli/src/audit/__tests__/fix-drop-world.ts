import type {ScriptedCall, World} from './fix-world.js';
import {finding, newWorld, worldEffects} from './fix-world.js';

// A `linguist-generated` CLI bundle the pre-commit hook rebuilds.
export const BUNDLE = '.gaia/cli/gaia';

const HEAD_FILES = {
  '.gaia/cli/src/x.ts': 'export const ten = 10;\n',
  '.gaia/cli/src/y.ts': 'export const eleven = 11;\n',
  '.gaia/manifest.json': JSON.stringify({files: {}}),
  [BUNDLE]: 'bundle\n',
  'src/a.ts': 'export const one = 1;\n',
  'src/c.ts': 'export const unrelated = 2;\n',
  'src/d.ts': 'export const four = 4;\n',
  'src/e.ts': 'export const five = 5;\n',
};

// The world keeps no trees: a restore of a HEAD file puts its HEAD content
// back and takes it off the changed list.
export const treeWorld = (overrides: Partial<World> = {}) => {
  const world = newWorld({headFiles: HEAD_FILES, ...overrides});
  const effects = worldEffects(world);
  const {files, run} = effects;
  const restored: string[] = [];

  effects.run = (command, args, options) => {
    const result = run(command, args, options);
    const file = args.at(-1) ?? '';
    const head = Object.entries(HEAD_FILES).find(([name]) =>
      file.endsWith(`:${name}`)
    );

    if (args.includes('cat-file') && head !== undefined) {
      return {...result, exitCode: 0};
    }

    if (args.includes('restore')) {
      restored.push(file);
      files.set(`/tree/${file}`, HEAD_FILES[file as 'src/a.ts']);
      world.changed = world.changed.filter((other) => other !== file);
    }

    return result;
  };

  for (const [file, text] of Object.entries(HEAD_FILES)) {
    files.set(`/tree/${file}`, text);
  }

  return {effects, restored, world};
};

export const second = (): ReturnType<typeof finding> =>
  finding({file: 'src/d.ts', id: 'review#2'});

// A summary naming src/e.ts puts it in the finding's budget.
export const namingE = 'a defect reaching src/e.ts';

export const third = (): ReturnType<typeof finding> =>
  finding({file: 'src/e.ts', id: 'review#3'});

/** What `stopsAtRerun` throws. */
export const RAN_AGAIN = 'the round ran again without the overrunning finding';

/** A second round's fixer call that stops there, for a test of the first round alone. */
export const stopsAtRerun: ScriptedCall = () => {
  throw new Error(RAN_AGAIN);
};
