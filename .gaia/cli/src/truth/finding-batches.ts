/** The calls that find things: extraction, the judge and the wording read. */
import {BATCH_WORDS, groupChunks} from './batches.js';
import {gateExtraction, gateVerdicts} from './gates.js';
import {readStart} from './run-record.js';
import {claimsToJudge, wordingChunks} from './settle.js';
import {bySize, toBatches} from './stage-batches.js';
import {planStage} from './stage-plan.js';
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
    {
      brief: 'judge',
      gate: (asked, answer) =>
        gateVerdicts(asked as readonly Claim[], answer, tree),
      model: 'sonnet',
      root: tree.root,
    }
  );

export const wordingBatches = (context: SweepContext, tree: Tree) => {
  const {effects, runFolder} = context;

  return toBatches(
    planStage(effects, runFolder, {
      rows: wordingChunks(effects, runFolder, tree),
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
