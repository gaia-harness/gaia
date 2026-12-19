/** What calibration measured a claim or a word to cost, and what a full run would come to. */
import {caseFolder, OLD_CASES} from './calibration-cases.js';
import {openCase} from './calibration-grade.js';
import type {KnownClaim} from './calibration-grade.js';
import {
  CLAIMS_PER_THOUSAND_WORDS,
  MESSAGE_WORDS_PER_CODE_CLAIM,
} from './projection.js';
import {readSpend} from './run-store.js';
import type {Measured} from './run-store.js';
import {doubtful, isCleared} from './settle.js';
import {chunksOf} from './start.js';
import {isIn, thousandWords} from './sweep-context.js';
import type {SweepContext, Text} from './sweep-context.js';

// The planted case is left out: its text is far denser in faults than real text.
const MEASURED_CASES = [...OLD_CASES, 'main'] as const;

// Used until a calibration has asked the repeat of the second look itself.
const STARTING_RATES: Readonly<Partial<Record<string, number>>> = {
  'rejudge-late-code': 0.024,
  'rejudge-late-prose': 0.024,
};

/**
 * Of the claims labelled true that a trial asked about once more, 1 in this
 * many was then held false. Used for each claim whose repeat has no answer.
 */
export const REPEATS_PER_HOLD = 38;

export type ProjectedStage = {
  /** The units that are an allowance, not a count of what calibration held. */
  allowance?: number;
  /** Dollars a unit, or nothing with neither a measured nor a starting rate. */
  rate?: number;
  stage: string;
  unit: 'claim' | 'rewording' | 'thousand words';
  units: number;
};

const measuredStages = ({
  effects,
  mainRoot,
}: SweepContext): Map<string, Measured> => {
  const measured = new Map<string, Measured>();

  for (const name of MEASURED_CASES) {
    const {measuredByStage} = readSpend(effects, caseFolder(mainRoot, name));

    for (const [stage, {units, usd}] of Object.entries(measuredByStage)) {
      const held = measured.get(stage) ?? {units: 0, usd: 0};

      measured.set(stage, {
        units: held.units + units,
        usd: held.usd + usd,
      });
    }
  }

  return measured;
};

const ratio = (part: number, whole: number): number =>
  whole === 0 ? 0 : part / whole;

/**
 * How often a claim needs a second look, how often that look is repeated, and
 * how often either holds the claim false, among the claims known to be true: the
 * known falses were picked, so their share says nothing about real text.
 */
const doubtShares = (
  known: readonly KnownClaim[],
  text: Text
): {
  allowance: number;
  confirmed: number;
  rejudged: number;
  repeated: number;
} => {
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

  const looked = inDoubt.filter(({firstLook}) => firstLook !== undefined);
  const cleared = looked.filter(({firstLook}) => isCleared(firstLook));
  const unrepeated = cleared.filter(({isRepeated}) => !isRepeated);
  const rejudged = ratio(inDoubt.length, trues.length);
  // With no second look to count, every one is taken to be repeated.
  const shareOfLooks = (rows: readonly KnownClaim[]): number =>
    rejudged * (looked.length === 0 ? 1 : ratio(rows.length, looked.length));
  const allowance = shareOfLooks(unrepeated) / REPEATS_PER_HOLD;

  return {
    allowance,
    confirmed: ratio(held.length, trues.length) + allowance,
    rejudged,
    repeated: shareOfLooks(cleared),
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
    code: codeWords * CLAIMS_PER_THOUSAND_WORDS.code,
    prose: proseWords * CLAIMS_PER_THOUSAND_WORDS.prose,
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
    const rate =
      own !== undefined && own.units > 0 ?
        own.usd / own.units
      : STARTING_RATES[name];

    return {
      stage: name,
      unit,
      units,
      ...(rate !== undefined && {rate}),
    };
  };

  return [
    stage('extract', 'thousand words', proseWords + codeWords),
    stage('judge-prose', 'claim', claims.prose),
    stage('judge-code', 'claim', claims.code),
    ...(['prose', 'code'] as const).flatMap((text) => [
      stage(`rejudge-${text}`, 'claim', claims[text] * shares[text].rejudged),
      stage(
        `rejudge-late-${text}`,
        'claim',
        claims[text] * shares[text].repeated
      ),
      {
        ...stage(
          `confirm-${text}`,
          'claim',
          claims[text] * shares[text].confirmed
        ),
        ...(shares[text].allowance > 0 && {
          allowance: claims[text] * shares[text].allowance,
        }),
      },
    ]),
    stage('wording', 'thousand words', wordingWords),
    stage('wording-check', 'rewording', wordingWords * rewordings),
  ];
};
