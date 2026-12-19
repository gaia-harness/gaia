/** How much work finding has, read and still unread, and what is left to pay for it. */
import {messageLines} from './batches.js';
import {projectFinding, stageProgress} from './budget.js';
import {readRun, readStart} from './run-record.js';
import {readSpend} from './run-store.js';
import type {StagePlan} from './runner.js';
import {extractedClaims} from './settle.js';
import {answeredBatches} from './stage-plan.js';
import {isIn, thousandWords} from './sweep-context.js';
import type {SweepContext, Text} from './sweep-context.js';
import type {Tree} from './tree.js';
import type {Chunk, Claim} from './types.js';

// Dollars per claim, or per 1,000 words, from the earlier passes. Nothing has
// measured the wording rate. Each gives way to this run's own rate.
const JUDGE_RATE = 0.012;
const EXTRACT_RATE = 0.033;
const WORDING_RATE = 0.2;

// What the earlier passes found, used until this run has extracted some text.
const CLAIMS_PER_THOUSAND_WORDS: Readonly<Record<Text, number>> = {
  code: 18,
  prose: 25,
};

// Printed messages are a few words on perhaps a third of the code claims' lines.
export const MESSAGE_WORDS_PER_CODE_CLAIM = 5;

/** The thousands of words of one kind of text that extraction has answered for. */
export const extractedWords = (
  {effects, runFolder}: Pick<SweepContext, 'effects' | 'runFolder'>,
  text: Text
): number =>
  thousandWords(
    answeredBatches<Chunk>(effects, runFolder, 'extract').flatMap(({rows}) =>
      rows.filter(isIn(text))
    )
  );

/** The claims one kind of text holds, with the unread part guessed from the read part. */
const expectedClaims = (
  {effects, runFolder}: SweepContext,
  claims: readonly Claim[],
  text: Text
): number => {
  const {extract, recheck} = readStart(effects, runFolder);
  const rechecked = recheck.filter(isIn(text)).length;

  if (!readRun(effects, runFolder).isJudgingExtracted) return rechecked;

  const asked = extract.filter(isIn(text));
  const found = claims.filter(isIn(text));
  const read = extractedWords({effects, runFolder}, text);
  const rate = read > 0 ? found.length / read : CLAIMS_PER_THOUSAND_WORDS[text];

  return rechecked + found.length + (thousandWords(asked) - read) * rate;
};

/** Every finding stage with all the work it will have, for the projection. */
export const findingStages = (
  context: SweepContext,
  tree: Tree
): StagePlan[] => {
  const {effects, runFolder} = context;
  const {secondShare} = readRun(effects, runFolder);
  const start = readStart(effects, runFolder);
  const claims = extractedClaims(effects, runFolder, tree);
  const prose = expectedClaims(context, claims, 'prose');
  const code = expectedClaims(context, claims, 'code');
  // The printed lines extraction has named are counted; only the unread part is
  // guessed. Calibration that only counts extraction rewords none of them.
  const unreadCode =
    code -
    claims.filter(isIn('code')).length -
    start.recheck.filter(isIn('code')).length;
  const messageWords =
    (
      start.extract.length > 0 &&
      start.wording.length > 0 &&
      readRun(effects, runFolder).isJudgingExtracted
    ) ?
      messageLines(claims, tree).reduce((sum, {words}) => sum + words, 0) +
      unreadCode * MESSAGE_WORDS_PER_CODE_CLAIM
    : 0;

  return [
    {
      id: 'extract',
      priorRate: EXTRACT_RATE,
      totalUnits: thousandWords(start.extract),
    },
    {id: 'judge-prose', priorRate: JUDGE_RATE, totalUnits: prose},
    {id: 'second-prose', priorRate: JUDGE_RATE, totalUnits: prose},
    {
      id: 'wording',
      priorRate: WORDING_RATE,
      totalUnits: thousandWords(start.wording) + messageWords / 1000,
    },
    {id: 'judge-code', priorRate: JUDGE_RATE, totalUnits: code},
    {id: 'second-code', priorRate: JUDGE_RATE, totalUnits: code * secondShare},
  ];
};

/** What finding still has to spend at the rates measured so far. */
export const leftToFind = (context: SweepContext, tree: Tree): number =>
  projectFinding({
    spentUsd: 0,
    stages: stageProgress(
      findingStages(context, tree),
      readSpend(context.effects, context.runFolder)
    ),
  }).totalUsd;
