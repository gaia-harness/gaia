/** What the requirement-conflict tests share: a conflict, a brief, a judge. */
import {challengeFindings} from '../challenge.js';
import {settleConflicts} from '../judge.js';
import type {Finding} from '../state.js';
import type {Spec} from './challenge-fixtures.js';
import {flowContext, replyingCall, withPrompts} from './challenge-fixtures.js';
import {fakeEffects} from './fake-effects.js';

export const CONFLICT =
  'REQUIREMENT-CONFLICT: "R1: names are kept as typed" vs "R2: names are trimmed"';

export const PRECEDENCE = 'when R1 and R2 disagree, R2 wins';

const brief = (lines: readonly string[]): string =>
  ['# Requirements', '', ...lines, ''].join('\n');

// Challenges `target` with the conflict settlement the flows pass.
export const challengeSettling = async (
  context: ReturnType<typeof flowContext>,
  target: Finding
): Promise<unknown> =>
  challengeFindings(context, [target], {settleConflicts}).catch(
    (error: unknown) => error
  );

// A context whose brief lists `requirements`, both as rendered and as the
// distilled requirements the run holds.
export const briefContext = (
  call: Parameters<typeof flowContext>[0],
  requirements: readonly string[]
): ReturnType<typeof flowContext> => {
  const effects = withPrompts(fakeEffects());

  effects.files.set('/run/audit/t/brief.md', brief(requirements));

  const context = flowContext(call, effects);

  context.state.requirements = requirements.map((line) => {
    const [, id = '', source = '', text = ''] =
      /^- (\S+) \((.*)\): (.*)$/.exec(line) ?? [];

    return {id, source, text};
  });

  return context;
};

// A challenger that reports the conflict, a judge that replies `judgeReply`,
// and a brief listing `requirements`.
export const conflictContext = (
  requirements: readonly string[],
  judgeReply: object
): {context: ReturnType<typeof flowContext>; specs: Spec[]} => {
  const {call, specs} = replyingCall({
    'challenge-r-1': CONFLICT,
    'judge-r-1': JSON.stringify(judgeReply),
  });

  return {context: briefContext(call, requirements), specs};
};
