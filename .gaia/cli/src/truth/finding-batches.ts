/** The calls that find things: extraction, the two judges and the wording read. */
import {BATCH_WORDS, groupChunks, messageLines} from './batches.js';
import {gateExtraction, gateVerdicts} from './gates.js';
import {readRun, readStart} from './run-record.js';
import type {Batch} from './runner.js';
import {claimsToJudge, extractedClaims} from './settle.js';
import {bySize, toBatches} from './stage-batches.js';
import {planSecondLook, planStage} from './stage-plan.js';
import {isIn, thousandWords} from './sweep-context.js';
import type {SweepContext, Text} from './sweep-context.js';
import type {Tree} from './tree.js';
import type {Chunk, Claim} from './types.js';
import {gateWordings} from './wording.js';

const BATCH_CLAIMS = 70;

const splitChunks = (chunks: readonly Chunk[]): Chunk[][] =>
  groupChunks(chunks, BATCH_WORDS);

export const extractBatches = (
  {effects, runFolder}: SweepContext,
  tree: Tree
) =>
  toBatches(
    planStage(effects, runFolder, {
      rows: readStart(effects, runFolder).extract,
      split: splitChunks,
      stage: 'extract',
    }),
    'extract',
    {
      brief: 'extract',
      gate: (asked, answer) =>
        gateExtraction(asked as readonly Chunk[], answer, tree),
      model: 'haiku',
      root: tree.root,
      unitsOf: thousandWords,
    }
  );

const judgeShape = (tree: Tree) =>
  ({
    brief: 'judge',
    gate: (asked, answer) =>
      gateVerdicts(asked as readonly Claim[], answer, tree),
    model: 'sonnet',
    root: tree.root,
  }) satisfies Pick<Batch, 'brief' | 'gate' | 'model' | 'root'>;

export const judgeBatches = (
  {effects, runFolder}: SweepContext,
  tree: Tree,
  text: Text
) =>
  toBatches(
    planStage(effects, runFolder, {
      rows: claimsToJudge(effects, runFolder, tree).filter(isIn(text)),
      split: bySize(BATCH_CLAIMS),
      stage: `judge-${text}`,
    }),
    `judge-${text}`,
    judgeShape(tree)
  );

export const secondBatches = (
  {effects, runFolder}: SweepContext,
  tree: Tree,
  text: Text
) => {
  const {secondShare, seed} = readRun(effects, runFolder);

  return toBatches(
    planSecondLook(effects, runFolder, {seed, share: secondShare, text}),
    `second-${text}`,
    judgeShape(tree)
  );
};

/** What is read for wording: prose, and the printed lines of code files, never their comments. */
export const wordingChunks = (
  {effects, runFolder}: Pick<SweepContext, 'effects' | 'runFolder'>,
  tree: Tree
): Chunk[] => [
  ...readStart(effects, runFolder).wording,
  // Calibration's known claims are there to be judged, not reworded.
  ...(readRun(effects, runFolder).isJudgingExtracted ?
    messageLines(extractedClaims(effects, runFolder, tree), tree)
  : []),
];

export const wordingBatches = (context: SweepContext, tree: Tree) => {
  const {effects, runFolder} = context;

  return toBatches(
    planStage(effects, runFolder, {
      rows: wordingChunks(context, tree),
      split: splitChunks,
      stage: 'wording',
    }),
    'wording',
    {
      brief: 'wording',
      gate: (asked, answer) =>
        gateWordings(asked as readonly Chunk[], answer, tree),
      model: 'opus',
      root: tree.root,
      unitsOf: thousandWords,
    }
  );
};
