import type {ProcessResult} from '../../util/run-process.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, ok} from './fake-effects.js';

type Call = {args: readonly string[]; command: string};

/** Answers the citation check: each of `paths` is a 50-line regular file at HEAD. */
export const regularFilesAtHead =
  (paths: readonly string[]) =>
  ({args, command}: Call): ProcessResult | undefined => {
    if (command !== 'git') return undefined;

    const target = args.at(-1) ?? '';

    if (args.includes('ls-tree')) {
      return paths.includes(target) ?
          ok(`100644 blob abc\t${target}\n`)
        : ok('');
    }

    if (args.includes('cat-file')) {
      return paths.includes(target.replace(/^HEAD:/, '')) ?
          ok('line\n'.repeat(50))
        : fail('missing', 128);
    }

    return undefined;
  };

/** `effects` with the citation check answered ahead of its own handling. */
export const withFilesAtHead = (
  effects: FakeEffects,
  paths: readonly string[]
): FakeEffects => {
  const inner = effects.run;
  const answer = regularFilesAtHead(paths);

  effects.run = (command, args, options) =>
    answer({args, command}) ?? inner(command, args, options);

  return effects;
};
