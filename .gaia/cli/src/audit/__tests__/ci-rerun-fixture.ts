import type {FlowContext} from '../state.js';
import {instantSleeps, NEW_HEAD, OLD_HEAD, setup} from './ci-fixture.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, ok} from './fake-effects.js';

export const running = (name: string, id: string): object => ({
  app: 'github-actions',
  name,
  state: null,
  status: 'in_progress',
  url: `https://github.com/o/r/actions/runs/${id}/job/1`,
});

/** A wait that exits with each of `waits` in turn, over `runs` on the audited head. */
export const stuckOn = (
  runs: object[],
  waits: number[],
  {
    isCancelSlow = false,
    isEnded = false,
    isRerunHung = false,
    isRerunRefused = false,
    required,
  }: {
    /** The cancelled run still reads as going when the wait for its end is over. */
    isCancelSlow?: boolean;
    /** The run has ended before anything is asked of it. */
    isEnded?: boolean;
    /** The new attempt never ends. */
    isRerunHung?: boolean;
    isRerunRefused?: boolean;
    required?: string[];
  } = {}
): {context: FlowContext; effects: FakeEffects; ghRuns: () => string[]} => {
  const {context, effects} = setup({
    heads: {
      [NEW_HEAD]: {runs},
      [OLD_HEAD]: {runs: [{name: 'test', state: 'success', url: ''}]},
    },
    required,
    wait: {exitCode: 0},
  });
  const {run} = effects;
  const rerun = new Set<string>();
  const cancelled = new Set<string>();

  instantSleeps(effects);
  effects.runAsync = async () => ({
    exitCode: waits.shift() ?? 0,
    stderr: '',
    stdout: '',
  });

  effects.run = (command, args, options) => {
    const answer = run(command, args, options);

    if (command !== 'gh' || args[0] !== 'run') return answer;

    const id = args[2] ?? '';

    if (args[1] === 'rerun') {
      if (isRerunRefused) return fail('not allowed');

      rerun.add(id);
    }

    if (args[1] === 'cancel') cancelled.add(id);

    if (!rerun.has(id)) {
      return ok(
        isEnded || (cancelled.has(id) && !isCancelSlow) ?
          '1 completed\n'
        : '1 in_progress\n'
      );
    }

    return ok(isRerunHung ? '2 in_progress\n' : '2 completed\n');
  };

  return {
    context,
    effects,
    ghRuns: () =>
      effects.runs
        .filter(
          ({args, command}) =>
            command === 'gh' &&
            args[0] === 'run' &&
            ['cancel', 'rerun'].includes(args[1] ?? '')
        )
        .map(({args}) => args.slice(1).join(' ')),
  };
};
