import path from 'node:path';
import type {OwnFixRun} from './own-fix-world.js';

/** Leaves every record unopenable, and returns what restores them. */
export const closeRecords = ({context}: OwnFixRun): (() => void) => {
  const {effects} = context;

  context.effects = {
    ...effects,
    readFile: (file) =>
      path.basename(file).startsWith('record-') ?
        undefined
      : effects.readFile(file),
  };

  return () => {
    context.effects = effects;
  };
};

const doNothing = (): void => {};

/** Changes nothing about the records, and returns what restores them. */
export const keepRecords = (): (() => void) => doNothing;
