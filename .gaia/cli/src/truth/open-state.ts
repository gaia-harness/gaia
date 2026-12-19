/** What a run still owes its claims. */
import {answeredSoFar} from './batch-answers.js';
import {rowKey} from './batches.js';
import {unreadChunks} from './ledger-store.js';
import {openClaims} from './settle.js';
import type {Judgments, SettledClaim} from './settle.js';
import {readPlan} from './stage-plan.js';
import type {Stage} from './stage-plan.js';
import type {SweepContext} from './sweep-context.js';
import type {Tree} from './tree.js';

const answersOf = (
  {effects, runFolder}: SweepContext,
  stages: readonly Stage[]
): ReturnType<typeof answeredSoFar>[] =>
  stages.flatMap((stage) =>
    readPlan(effects, runFolder, stage).map(({id, rows}) =>
      answeredSoFar({effects, runFolder}, {id, input: rows})
    )
  );

/** The ids of claims the confirm step closed without an answer and will not ask about again. */
export const closedAtConfirm = (context: SweepContext): ReadonlySet<unknown> =>
  new Set(
    answersOf(context, ['confirm-prose', 'confirm-code']).flatMap(
      (answer) => answer.missing
    )
  );

/**
 * Whether the run may still call some claim false, and how many claims it
 * closed without an answer, which no step asks for again. A claim only the
 * repeat of the second look was closed without is settled, so it is not one.
 */
export const openState = (
  context: SweepContext,
  {
    claims,
    judgments,
    tree,
  }: {claims: readonly SettledClaim[]; judgments: Judgments; tree: Tree}
): {closedCount: number; isOpen: boolean} => {
  const {held, unjudged, waiting} = openClaims(claims, judgments);
  const byStep = [
    {
      answers: answersOf(context, ['judge-prose', 'judge-code']),
      rows: unjudged,
    },
    {
      answers: answersOf(context, ['rejudge-prose', 'rejudge-code']),
      rows: waiting,
    },
    {
      answers: answersOf(context, ['confirm-prose', 'confirm-code']),
      rows: held,
    },
  ].map(({answers, rows}) => {
    const missing = new Set(answers.flatMap((answer) => answer.missing));
    const closed = rows.filter(({id}) => missing.has(id));

    return {closed, isOpen: closed.length < rows.length};
  });

  const closedRanges = new Set(
    answersOf(context, ['extract']).flatMap((answer) => answer.missing)
  );

  return {
    closedCount: byStep.reduce((sum, {closed}) => sum + closed.length, 0),
    isOpen:
      byStep.some(({isOpen}) => isOpen) ||
      unreadChunks(context, tree, 'extract').some(
        (chunk) => !closedRanges.has(rowKey(chunk))
      ),
  };
};
