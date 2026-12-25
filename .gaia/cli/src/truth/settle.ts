/** Joins every stage's answers into what the run says about each claim and rewording. */
import type {Effects} from '../audit/effects.js';
import {doubtfulClaims, messageLines, rowKey} from './batches.js';
import type {DoubtfulClaim} from './batches.js';
import {isCommentLine, QUOTE_REACH} from './gates.js';
import {readRun, readStart} from './run-record.js';
import {readAnswer} from './run-store.js';
import {answersById, closedRows, readPlan} from './stage-plan.js';
import type {Tree} from './tree.js';
import type {
  Chunk,
  CitedRow,
  Claim,
  Confirmation,
  ExtractedChunk,
  FoundWording,
  Rejudgement,
  Verdict,
  Wording,
  WordingCheck,
} from './types.js';

/** What the stages have said so far. */
export type Judgments = {
  confirmations: ReadonlyMap<string, Confirmation>;
  /**
   * The second look at each claim, once it is done: one that clears the claim
   * (`isCleared`) is left out until its repeat is answered or closed.
   */
  rejudgements: ReadonlyMap<string, Rejudgement>;
  verdicts: ReadonlyMap<string, Verdict>;
};

export type SettledClaim = {
  claim: Claim;
  confirmation?: Confirmation;
  evidence: CitedRow;
  judges: string[];
  /** `gone`: the second look found no such statement. */
  verdict: 'false' | 'gone' | 'true' | 'unsure';
};

const NO_EVIDENCE: CitedRow = {citations: [], searches: []};

export const surfaceOf = (
  tree: Tree,
  {line, path, surface}: Pick<Claim, 'line' | 'path' | 'surface'>
): Claim['surface'] => {
  if (path.endsWith('.md')) return 'doc';

  // A comment that follows code on its line is only known from the extraction.
  return surface === 'comment' || isCommentLine(tree.lines(path)?.[line - 1]) ?
      'comment'
    : 'message';
};

/** The line that holds the quote, since a later run watches that line for a change. */
const quotedLine = (
  tree: Tree,
  path: string,
  {line, quote}: {line: number; quote: string}
): number => {
  const lines = tree.lines(path) ?? [];
  const near = Array.from(
    {length: 2 * QUOTE_REACH + 1},
    (_item, index) => line - QUOTE_REACH + index
  ).toSorted((a, b) => Math.abs(a - line) - Math.abs(b - line));

  return (
    near.find((at) => lines[at - 1]?.includes(quote.trim()) === true) ?? line
  );
};

const pad = (value: number, width = 3): string =>
  String(value).padStart(width, '0');

/** Every claim extracted so far, its id fixed by its batch and place in it. */
export const extractedClaims = (
  effects: Effects,
  runFolder: string,
  tree: Tree
): Claim[] =>
  readPlan<Chunk>(effects, runFolder, 'extract').flatMap(({id, number, rows}) =>
    (readAnswer<ExtractedChunk>(effects, runFolder, id) ?? [])
      .flatMap(({claims, ...range}) =>
        claims.map((claim) => ({
          ...claim,
          path: range.path,
          stratum:
            rows.find((row) => rowKey(row) === rowKey(range))?.stratum ?? '',
        }))
      )
      .map((claim, index) => {
        const line = quotedLine(tree, claim.path, claim);

        return {
          ...claim,
          id: `T${number}-${pad(index + 1)}`,
          line,
          surface: surfaceOf(tree, {...claim, line}),
        };
      })
  );

/** The claims this run judges. */
export const claimsToJudge = (
  effects: Effects,
  runFolder: string,
  tree: Tree
): Claim[] => [
  ...(readRun(effects, runFolder).isJudgingExtracted ?
    extractedClaims(effects, runFolder, tree)
  : []),
  ...readStart(effects, runFolder).recheck,
];

/** What is read for wording: prose, and the printed lines of code files, never their comments. */
export const wordingChunks = (
  effects: Effects,
  runFolder: string,
  tree: Tree
): Chunk[] => [
  ...readStart(effects, runFolder).wording,
  // Where calibration extracts only to count, nothing it finds is reworded.
  ...(readRun(effects, runFolder).isJudgingExtracted ?
    messageLines(extractedClaims(effects, runFolder, tree), tree)
  : []),
];

/** The first answer of the second look, whatever its repeat says. */
export const firstRejudgements = (
  effects: Effects,
  runFolder: string
): Map<string, Rejudgement> =>
  answersById(effects, runFolder, ['rejudge-prose', 'rejudge-code']);

const REPEAT_STAGES = ['rejudge-late-prose', 'rejudge-late-code'] as const;

/** What the repeat of the second look said. */
export const repeatedRejudgements = (
  effects: Effects,
  runFolder: string
): Map<string, Rejudgement> => answersById(effects, runFolder, REPEAT_STAGES);

/** The claims whose repeat was closed without an answer, so the first answer stands. */
export const closedRepeats = (effects: Effects, runFolder: string): Claim[] =>
  REPEAT_STAGES.flatMap((stage) =>
    closedRows<Claim>(effects, runFolder, stage)
  );

/** Dropped, and not as gone, so it is asked about once more. */
export const isCleared = (row: Rejudgement | undefined): boolean =>
  row?.verdict === 'drop' && !row.gone;

/** The repeat can only hold a claim false; otherwise the first answer stands. */
const settledRejudgements = (
  effects: Effects,
  runFolder: string
): Map<string, Rejudgement> => {
  const first = firstRejudgements(effects, runFolder);

  if (readRun(effects, runFolder).isLookingTwice !== true) return first;

  const repeats = repeatedRejudgements(effects, runFolder);
  const closedWithout = new Set(
    closedRepeats(effects, runFolder).map(({id}) => id)
  );

  return new Map(
    [...first].flatMap(([id, row]): [string, Rejudgement][] => {
      const repeat = repeats.get(id);

      if (!isCleared(row)) return [[id, row]];

      if (repeat !== undefined && repeat.verdict !== 'drop') {
        return [[id, repeat]];
      }

      return repeat !== undefined || closedWithout.has(id) ? [[id, row]] : [];
    })
  );
};

export const readJudgments = (
  effects: Effects,
  runFolder: string
): Judgments => ({
  confirmations: answersById(effects, runFolder, [
    'confirm-prose',
    'confirm-code',
  ]),
  rejudgements: settledRejudgements(effects, runFolder),
  verdicts: answersById(effects, runFolder, ['judge-prose', 'judge-code']),
});

export const doubtful = (
  claims: readonly Claim[],
  {verdicts}: Judgments
): DoubtfulClaim[] => doubtfulClaims(claims, verdicts);

/** The doubtful claims the second look is asked about once more. */
export const claimsToRepeat = (
  effects: Effects,
  runFolder: string,
  claims: readonly DoubtfulClaim[]
): DoubtfulClaim[] => {
  if (readRun(effects, runFolder).isLookingTwice !== true) return [];

  const first = firstRejudgements(effects, runFolder);

  return claims.filter(({id}) => isCleared(first.get(id)));
};

/** The claims still waiting for each step. */
export const openClaims = (
  claims: readonly SettledClaim[],
  judgments: Judgments
): Record<'held' | 'unjudged' | 'waiting', Claim[]> => ({
  held: claims
    .map(({claim}) => claim)
    .filter(({id}) => {
      const row = judgments.rejudgements.get(id);

      return (
        row !== undefined &&
        row.verdict !== 'drop' &&
        !judgments.confirmations.has(id)
      );
    }),
  unjudged: claims
    .filter(({judges}) => judges.length === 0)
    .map(({claim}) => claim),
  waiting: doubtful(
    claims.map(({claim}) => claim),
    judgments
  ).filter(({id}) => !judgments.rejudgements.has(id)),
});

const settledVerdict = (
  claim: Claim,
  judgments: Judgments
): {evidence: CitedRow; verdict: SettledClaim['verdict']} => {
  const confirmation = judgments.confirmations.get(claim.id);
  const rejudgement = judgments.rejudgements.get(claim.id);
  const dropped = [confirmation, rejudgement].find(
    (row) => row?.verdict === 'drop'
  );

  if (confirmation !== undefined && confirmation.verdict !== 'drop') {
    return {evidence: confirmation, verdict: 'false'};
  }

  // The second look reads the tree the claim came from: no such statement there
  // means there never was one. The confirm may read a newer tree, where the file may
  // only have moved, so its claim stays open for the next run.
  if (dropped?.gone && dropped === rejudgement) {
    return {evidence: NO_EVIDENCE, verdict: 'gone'};
  }

  if (dropped !== undefined) {
    return dropped.unverifiable || dropped.gone ?
        {evidence: NO_EVIDENCE, verdict: 'unsure'}
      : {evidence: dropped, verdict: 'true'};
  }

  const said = judgments.verdicts.get(claim.id);

  // Held false with no confirmation, or in doubt with no finished second look. A
  // second look that held it can stand beside a `true` judge in an older run.
  if (
    rejudgement !== undefined ||
    said === undefined ||
    doubtful([claim], judgments).length > 0
  ) {
    return {evidence: NO_EVIDENCE, verdict: 'unsure'};
  }

  return {evidence: said, verdict: said.verdict};
};

export const settleClaims = (
  claims: readonly Claim[],
  judgments: Judgments
): SettledClaim[] =>
  claims.map((claim) => {
    const {confirmations, rejudgements, verdicts} = judgments;
    const {evidence, verdict} = settledVerdict(claim, judgments);

    return {
      claim,
      confirmation:
        verdict === 'false' ? confirmations.get(claim.id) : undefined,
      evidence: {citations: evidence.citations, searches: evidence.searches},
      judges: Object.entries({
        confirm: confirmations,
        judge: verdicts,
        rejudge: rejudgements,
      }).flatMap(([name, rows]) => (rows.has(claim.id) ? [name] : [])),
      verdict,
    };
  });

/** What the run says about each of its claims, and the answers behind it. */
export const settleRun = (
  effects: Effects,
  runFolder: string,
  tree: Tree
): {claims: SettledClaim[]; judgments: Judgments} => {
  const judgments = readJudgments(effects, runFolder);

  return {
    claims: settleClaims(claimsToJudge(effects, runFolder, tree), judgments),
    judgments,
  };
};

/** Every rewording found so far, numbered by its batch and place in it. */
export const foundWordings = (effects: Effects, runFolder: string): Wording[] =>
  readPlan(effects, runFolder, 'wording').flatMap(({id, number}) =>
    (readAnswer<FoundWording>(effects, runFolder, id) ?? []).map(
      (row, index) => ({
        ...row,
        id: `W${number}-${pad(index + 1)}`,
      })
    )
  );

/** The claims the confirm step flagged as a bug in the code, a claim it then dropped included. */
export const behaviorBugs = (
  claims: readonly SettledClaim[],
  {confirmations}: Judgments
): {claim: Claim; confirmation: Confirmation}[] =>
  claims.flatMap(({claim}) => {
    const confirmation = confirmations.get(claim.id);

    return confirmation?.behavior_bug ? [{claim, confirmation}] : [];
  });

export type SettledWording = Wording & {check: WordingCheck};

/** The rewordings the meaning check answered, each with the text it approved. */
export const settledWordings = (
  effects: Effects,
  runFolder: string
): SettledWording[] => {
  const checks = answersById<WordingCheck>(effects, runFolder, [
    'wording-check',
  ]);

  return foundWordings(effects, runFolder).flatMap((row) => {
    const check = checks.get(row.id);

    return check === undefined ?
        []
      : [
          {
            ...row,
            check,
            new: check.verdict === 'amend' ? (check.new ?? row.new) : row.new,
          },
        ];
  });
};

/** The rewordings the meaning check did not reject. */
export const keptWordings = (
  effects: Effects,
  runFolder: string
): SettledWording[] =>
  settledWordings(effects, runFolder).filter(
    ({check}) => check.verdict !== 'reject'
  );
