/** What calibration measured a claim or a word to cost, and what a full run would come to. */
import {caseFolder, OLD_CASES} from './calibration-cases.js';
import {openCase} from './calibration-grade.js';
import type {KnownClaim} from './calibration-grade.js';
import {extractedWords, MESSAGE_WORDS_PER_CODE_CLAIM} from './projection.js';
import {readSpend} from './run-store.js';
import {doubtful, extractedClaims} from './settle.js';
import {kindOf} from './stage-batches.js';
import {chunksOf, SECOND_LOOK_SHARE} from './start.js';
import {isIn, thousandWords} from './sweep-context.js';
import type {SweepContext, Text} from './sweep-context.js';

// The planted case is left out: its text is far denser in faults than real text.
const MEASURED_CASES = [...OLD_CASES, 'main'] as const;

export type ProjectedStage = {
  /** Dollars a unit, or nothing when calibration ran no such call. */
  rate?: number;
  stage: string;
  unit: 'claim' | 'rewording' | 'thousand words';
  units: number;
};

type Measured = {units: number; usd: number};

const measuredStages = ({
  effects,
  mainRoot,
}: SweepContext): Map<string, Measured> => {
  const measured = new Map<string, Measured>();

  for (const name of MEASURED_CASES) {
    const {unitsByStage, usdByStage} = readSpend(
      effects,
      caseFolder(mainRoot, name)
    );

    for (const [stage, usd] of Object.entries(usdByStage)) {
      const held = measured.get(kindOf(stage)) ?? {units: 0, usd: 0};

      measured.set(kindOf(stage), {
        units: held.units + (unitsByStage[stage] ?? 0),
        usd: held.usd + usd,
      });
    }
  }

  return measured;
};

const ratio = (part: number, whole: number): number =>
  whole === 0 ? 0 : part / whole;

/** How many claims a thousand words held, over every file extracted. */
const claimDensity = (context: SweepContext, text: Text): number => {
  const read = MEASURED_CASES.map((name) => {
    const {runFolder, tree} = openCase(context, name);

    return {
      claims: extractedClaims(context.effects, runFolder, tree).filter(
        isIn(text)
      ).length,
      words: extractedWords({...context, runFolder}, text),
    };
  });

  return ratio(
    read.reduce((sum, {claims}) => sum + claims, 0),
    read.reduce((sum, {words}) => sum + words, 0)
  );
};

/**
 * How often a claim needs a second look, and how often that holds it false,
 * among the claims known to be true: the known falses were picked, so their
 * share says nothing about real text.
 */
const doubtShares = (
  known: readonly KnownClaim[],
  text: Text
): {confirmed: number; rejudged: number} => {
  const trues = known.filter(
    ({expected, settled}) => expected === 'true' && isIn(text)(settled.claim)
  );
  const inDoubt = trues.filter(
    ({judgments, settled}) => doubtful([settled.claim], judgments).length > 0
  );
  const held = inDoubt.filter(({judgments, settled}) => {
    const row = judgments.rejudgements.get(settled.claim.id);

    return row !== undefined && row.verdict !== 'drop';
  });

  return {
    confirmed: ratio(held.length, trues.length),
    rejudged: ratio(inDoubt.length, trues.length),
  };
};

/** Each stage of a full run over today's text, at the rates calibration measured. */
export const projectFullRun = (
  context: SweepContext,
  known: readonly KnownClaim[]
): ProjectedStage[] => {
  const measured = measuredStages(context);
  const chunks = chunksOf(openCase(context, 'main').tree);
  const proseWords = thousandWords(chunks.filter(isIn('prose')));
  const codeWords = thousandWords(chunks.filter(isIn('code')));
  const claims = {
    code: codeWords * claimDensity(context, 'code'),
    prose: proseWords * claimDensity(context, 'prose'),
  };
  const shares = {
    code: doubtShares(known, 'code'),
    prose: doubtShares(known, 'prose'),
  };
  const wordingWords =
    proseWords + (claims.code * MESSAGE_WORDS_PER_CODE_CLAIM) / 1000;
  const rewordings = ratio(
    measured.get('wording-check')?.units ?? 0,
    measured.get('wording')?.units ?? 0
  );

  const stage = (
    name: string,
    unit: ProjectedStage['unit'],
    units: number
  ): ProjectedStage => {
    const own = measured.get(name);

    return {
      stage: name,
      unit,
      units,
      ...(own !== undefined && own.units > 0 && {rate: own.usd / own.units}),
    };
  };

  return [
    stage('extract', 'thousand words', proseWords + codeWords),
    stage('judge-prose', 'claim', claims.prose * 2),
    stage('judge-code', 'claim', claims.code * (1 + SECOND_LOOK_SHARE)),
    ...(['prose', 'code'] as const).flatMap((text) => [
      stage(`rejudge-${text}`, 'claim', claims[text] * shares[text].rejudged),
      stage(`confirm-${text}`, 'claim', claims[text] * shares[text].confirmed),
    ]),
    stage('wording', 'thousand words', wordingWords),
    stage('wording-check', 'rewording', wordingWords * rewordings),
  ];
};
