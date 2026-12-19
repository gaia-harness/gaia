/** What a run still owes its claims and rewordings. */
import {answeredSoFar} from './batch-answers.js';
import {rowKey} from './batches.js';
import {unreadChunks} from './ledger-store.js';
import {confirmTree, readRun} from './run-record.js';
import {foundWordings, openClaims} from './settle.js';
import type {Judgments, SettledClaim} from './settle.js';
import {wordingsToCheck} from './settling-batches.js';
import {isPlanned, readPlan} from './stage-plan.js';
import type {Stage} from './stage-plan.js';
import type {SweepContext} from './sweep-context.js';
import {openTree} from './tree.js';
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

/** Whether a rewording the run found still waits for its check, planned or not. */
const owesChecks = (context: SweepContext, tree: Tree): boolean => {
  const {effects, runFolder} = context;

  if (!isPlanned(effects, runFolder, 'wording-check')) {
    return foundWordings(effects, runFolder).length > 0;
  }

  const planned = new Set(
    readPlan<{id: string}>(effects, runFolder, 'wording-check').flatMap(
      ({rows}) => rows.map(({id}) => id)
    )
  );
  const current = openTree(
    effects,
    confirmTree(runFolder, readRun(effects, runFolder))
  );

  return (
    answersOf(context, ['wording-check']).some(({left}) => left.length > 0) ||
    wordingsToCheck(context, tree, current).some(({id}) => !planned.has(id))
  );
};

/**
 * Whether the run may still call some claim false, whether it has rewordings
 * left to read or check, and how many claims and rewordings it closed without an
 * answer, which no step asks for again. A claim only the repeat of the second
 * look was closed without is settled, so it is not one.
 */
export const openState = (
  context: SweepContext,
  {
    claims,
    judgments,
    tree,
  }: {claims: readonly SettledClaim[]; judgments: Judgments; tree: Tree}
): {
  closedCount: number;
  isOpen: boolean;
  owesWording: boolean;
  uncheckedCount: number;
} => {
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

  const owesRanges = (stage: 'extract' | 'wording'): boolean => {
    const closed = new Set(
      answersOf(context, [stage]).flatMap((answer) => answer.missing)
    );

    return unreadChunks(context, tree, stage).some(
      (chunk) => !closed.has(rowKey(chunk))
    );
  };

  return {
    closedCount: byStep.reduce((sum, {closed}) => sum + closed.length, 0),
    isOpen: byStep.some(({isOpen}) => isOpen) || owesRanges('extract'),
    owesWording: owesRanges('wording') || owesChecks(context, tree),
    uncheckedCount: answersOf(context, ['wording-check']).flatMap(
      (answer) => answer.missing
    ).length,
  };
};
