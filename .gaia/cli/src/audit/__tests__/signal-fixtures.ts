import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {PATH_CLASSES_FILE} from '../path-classes.js';
import {specialistAuditSignal} from '../signal.js';
import type {Finding} from '../state.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';

export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..'
);

export const SHIPPED_CLASSES = readFileSync(
  path.join(REPO_ROOT, PATH_CLASSES_FILE),
  'utf8'
);

export const signalFor = (
  changed: 'unreadable' | string[],
  options: {
    enforcement?: string[];
    findings?: Finding[];
    signalFile?: null | string;
  } = {}
): ReturnType<typeof specialistAuditSignal> => {
  const effects = fakeEffects({
    onRun: ({args, command}) =>
      command === 'git' && args.includes('--name-only') ?
        changed === 'unreadable' ?
          fail('bad revision')
        : ok(`${changed.join('\0')}\0`)
      : command === 'bash' && args.includes('enforcement-paths') ?
        ok((options.enforcement ?? []).join('\n'))
      : undefined,
  });
  const signalFile =
    options.signalFile === undefined ? SHIPPED_CLASSES : options.signalFile;

  if (signalFile !== null) {
    effects.files.set(`/machinery/${PATH_CLASSES_FILE}`, signalFile);
  }

  return specialistAuditSignal(
    flowContext(effects, async () => {
      throw new Error('the signal never calls a model');
    }),
    options.findings ?? []
  );
};
