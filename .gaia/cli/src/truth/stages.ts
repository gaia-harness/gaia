/**
 * Runs the sweep's stages in order: finding first (extract, judge, reword),
 * most useful text first, then settling (re-judge, re-judge what that cleared,
 * confirm, check rewordings). Running it again picks up where it stopped.
 */
import {
  extractBatches,
  judgeBatches,
  wordingBatches,
} from './finding-batches.js';
import type {Stop} from './progress.js';
import {findingStages} from './projection.js';
import {confirmTree, judgedTree, readRun, writeRun} from './run-record.js';
import type {RunRecord} from './run-record.js';
import {runBatches} from './runner.js';
import type {Batch} from './runner.js';
import {
  confirmBatches,
  rejudgeBatches,
  wordingCheckBatches,
} from './settling-batches.js';
import type {SweepContext} from './sweep-context.js';
import {openTree} from './tree.js';
import type {Tree} from './tree.js';
import {addWorktree, currentMain} from './worktrees.js';

/**
 * The tree falses are confirmed in, the text the fixes edit: the commit the run
 * record names, or else main as it is when confirming starts.
 */
const openConfirmTree = (
  {effects, mainRoot, runFolder}: SweepContext,
  record: RunRecord
): Tree => {
  const confirmCommit = record.confirmCommit ?? currentMain(effects, mainRoot);

  if (record.confirmCommit === undefined) {
    writeRun(effects, runFolder, {...record, confirmCommit});
  }

  const folder = confirmTree(runFolder, {...record, confirmCommit});

  addWorktree(effects, {commit: confirmCommit, folder, mainRoot});

  return openTree(effects, folder);
};

const runStages = async (
  context: SweepContext,
  {
    isPastProjection,
    limitUsd,
    plans,
    tree,
  }: {
    isPastProjection: boolean;
    limitUsd: number;
    plans: readonly (() => Batch[])[];
    tree: Tree;
  }
): Promise<Stop | undefined> => {
  for (const plan of plans) {
    const batches = plan();

    // eslint-disable-next-line no-await-in-loop -- each stage is planned from the answers of the one before
    const {stop} = await runBatches(
      {
        ...context,
        isPastProjection,
        limitUsd,
        stages: () => findingStages(context, tree),
      },
      batches
    );

    if (stop !== undefined) return stop;
  }

  return undefined;
};

/** Extracts the claims of the new text, so they can be counted before any is judged. */
export const extractClaims = async (
  context: SweepContext
): Promise<Stop | undefined> => {
  const {effects, runFolder} = context;
  const tree = openTree(effects, judgedTree(runFolder));

  return runStages(context, {
    // Until the text is read, the number of claims is a guess too rough to stop on.
    isPastProjection: true,
    limitUsd: readRun(effects, runFolder).findingUsd,
    plans: [() => extractBatches(context, tree)],
    tree,
  });
};

/** Every stage after extraction; `extractingStopped` is what ended that one early. */
export const judgeAndSettle = async (
  context: SweepContext,
  {
    extractingStopped,
    isPastProjection,
  }: {extractingStopped: Stop | undefined; isPastProjection: boolean}
): Promise<Stop | undefined> => {
  const {effects, runFolder} = context;
  const record = readRun(effects, runFolder);
  const tree = openTree(effects, judgedTree(runFolder));
  const findingStopped =
    extractingStopped ??
    (await runStages(context, {
      isPastProjection,
      limitUsd: record.findingUsd,
      plans: [
        () => judgeBatches(context, tree, 'prose'),
        ...(record.isClaimsOnly ? [] : [() => wordingBatches(context, tree)]),
        () => judgeBatches(context, tree, 'code'),
      ],
      tree,
    }));

  // Out of money for finding, what was found can still be confirmed and fixed.
  if (findingStopped !== undefined && findingStopped.reason !== 'budget') {
    return findingStopped;
  }

  const current = openConfirmTree(context, record);
  const settlingStopped = await runStages(context, {
    // The projection covers finding, which is over.
    isPastProjection: true,
    limitUsd: record.settlingUsd,
    plans: [
      () => rejudgeBatches(context, tree, {isRepeat: false, text: 'prose'}),
      () => rejudgeBatches(context, tree, {isRepeat: true, text: 'prose'}),
      () => confirmBatches(context, tree, {current, text: 'prose'}),
      () => rejudgeBatches(context, tree, {isRepeat: false, text: 'code'}),
      () => rejudgeBatches(context, tree, {isRepeat: true, text: 'code'}),
      () => confirmBatches(context, tree, {current, text: 'code'}),
      ...(record.isClaimsOnly ?
        []
      : [() => wordingCheckBatches(context, tree, current)]),
    ],
    tree,
  });

  return settlingStopped ?? findingStopped;
};

/** Runs or resumes every stage; the stop says why some are not done. */
export const runSweep = async (
  context: SweepContext,
  {isPastProjection}: {isPastProjection: boolean}
): Promise<Stop | undefined> =>
  judgeAndSettle(context, {
    extractingStopped: await extractClaims(context),
    isPastProjection,
  });
