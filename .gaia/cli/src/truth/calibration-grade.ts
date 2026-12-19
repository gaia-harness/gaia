/** Grades calibration's cases against what is known about their text. */
import {
  caseFolder,
  OLD_CASES,
  oldRun,
  readSample,
  SHARDED_PAGE,
} from './calibration-cases.js';
import type {CaseName} from './calibration-cases.js';
import {PLANTED_CLAIMS, PLANTED_RULES} from './fixtures/planted.js';
import {judgedTree} from './run-record.js';
import {extractedClaims, keptWordings, settleRun} from './settle.js';
import type {Judgments, SettledClaim} from './settle.js';
import {recheckId} from './start.js';
import type {SweepContext} from './sweep-context.js';
import {openTree} from './tree.js';
import type {Tree} from './tree.js';
import {findOnce} from './wording.js';

export type Check = {
  detail: string;
  /** Nothing while a person still has to answer, or when it does not apply. */
  isPassed?: boolean;
  name: string;
};

export type KnownClaim = {
  expected: 'false' | 'true';
  judgments: Judgments;
  settled: SettledClaim;
};

const LEAST_FOUND_BY_ONE = 0.65;
const LEAST_FOUND_BY_TWO = 0.85;
const MOST_TRUE_HELD_FALSE = 0.02;
const LEAST_EXTRACTED = 0.85;
const LEAST_RIGHT_ACTIONS = 8;
const LEAST_PLANTED_FOUND = 16;
const MOST_CLEAN_FLAGGED = 2;

// The old claims carry no quote, so only their lines can be compared.
const LINE_REACH = 1;

export const percent = (part: number, whole: number): string =>
  whole === 0 ? 'none' : `${Math.round((100 * part) / whole)}%`;

const shareOf = (part: number, whole: number): string =>
  `${part} of ${whole} (${percent(part, whole)})`;

export const openCase = (
  {effects, mainRoot}: SweepContext,
  name: CaseName
): {runFolder: string; tree: Tree} => {
  const runFolder = caseFolder(mainRoot, name);

  return {runFolder, tree: openTree(effects, judgedTree(runFolder))};
};

/** Every claim the old passes settled, with what this one says of it. */
export const knownClaims = (context: SweepContext): KnownClaim[] => {
  const {effects} = context;
  const sample = readSample(context);

  return OLD_CASES.flatMap((name) => {
    const {runFolder, tree} = openCase(context, name);
    const {claims, judgments} = settleRun(effects, runFolder, tree);
    const byId = new Map(claims.map((row) => [row.claim.id, row]));

    return oldRun(sample, name).claims.flatMap(({expected}, index) => {
      const settled = byId.get(recheckId(index));

      return settled === undefined ? [] : [{expected, judgments, settled}];
    });
  });
};

const knownFalseChecks = (known: readonly KnownClaim[]): Check[] => {
  const falses = known.filter(({expected}) => expected === 'false');
  const said = falses.map(
    ({
      judgments: {first, second},
      settled: {
        claim: {id},
      },
    }) => [first.get(id)?.verdict, second.get(id)?.verdict]
  );
  const calls = said.flat();
  const byOne = calls.filter((verdict) => verdict === 'false').length;
  const byEither = said.filter((verdicts) => verdicts.includes('false')).length;
  const held = falses.filter(({settled}) => settled.verdict === 'false').length;
  const missing = calls.filter((verdict) => verdict === undefined).length;

  return [
    {
      detail: `${shareOf(byOne, calls.length)} of single judgments, at least ${percent(LEAST_FOUND_BY_ONE, 1)} wanted; ${missing} judgments are missing and count as misses`,
      isPassed: byOne >= LEAST_FOUND_BY_ONE * calls.length,
      name: 'one judge catches known falses',
    },
    {
      detail: `${shareOf(byEither, falses.length)}, at least ${percent(LEAST_FOUND_BY_TWO, 1)} wanted; ${held} were confirmed false in the end`,
      isPassed: byEither >= LEAST_FOUND_BY_TWO * falses.length,
      name: 'two judges catch known falses',
    },
  ];
};

/** The claims the old judges called true and this run confirmed false. */
export const newFinds = (known: readonly KnownClaim[]): SettledClaim[] =>
  known
    .filter(
      ({expected, settled}) =>
        expected === 'true' && settled.verdict === 'false'
    )
    .map(({settled}) => settled);

const trueTextCheck = (known: readonly KnownClaim[]): Check => {
  const trues = known.filter(({expected}) => expected === 'true');
  const held = newFinds(known).length;

  return {
    detail: `${shareOf(held, trues.length)} confirmed false, at most ${percent(MOST_TRUE_HELD_FALSE, 1)} wanted; each is listed under New finds, since the old judges can have been wrong`,
    isPassed: held <= MOST_TRUE_HELD_FALSE * trues.length,
    name: 'leaves true text alone',
  };
};

const extractionCheck = (context: SweepContext): Check => {
  const sample = readSample(context);
  const wanted = OLD_CASES.flatMap((name) => {
    const {runFolder, tree} = openCase(context, name);
    const found = extractedClaims(context.effects, runFolder, tree);

    return oldRun(sample, name).extracted.map(({line, path}) =>
      found.some(
        (claim) =>
          claim.path === path && Math.abs(claim.line - line) <= LINE_REACH
      )
    );
  });
  const found = wanted.filter(Boolean).length;

  return {
    detail: `${shareOf(found, wanted.length)} of the old claims, at least ${percent(LEAST_EXTRACTED, 1)} wanted; a loose match, any claim within a line of the old one`,
    isPassed: found >= LEAST_EXTRACTED * wanted.length,
    name: 'finds the claims',
  };
};

const MISSING_LEG = 'protected-tests';

/** The two statements, found by their text, that leave a leg out. */
const shardedFalses = (tree: Tree): number[] =>
  (tree.lines(SHARDED_PAGE) ?? []).flatMap((line, index) =>
    (
      (line.startsWith('- `shards`, a matrix') ||
        line.includes('commitlint steps at 2')) &&
      !line.includes(MISSING_LEG)
    ) ?
      [index + 1]
    : []
  );

const shardedCheck = (context: SweepContext): Check => {
  const {runFolder, tree} = openCase(context, 'main');
  const wanted = shardedFalses(tree);
  const {claims} = settleRun(context.effects, runFolder, tree);
  const found = wanted.filter((line) =>
    claims.some(
      ({claim, confirmation}) =>
        confirmation !== undefined &&
        claim.path === SHARDED_PAGE &&
        claim.line === line &&
        // Another false on the same long line is not the one that is known.
        [confirmation.reason, confirmation.truth, confirmation.new].some(
          (text) => text?.includes(MISSING_LEG)
        )
    )
  );

  return wanted.length === 0 ?
      {
        detail: `does not apply, because main no longer holds either statement in ${SHARDED_PAGE}`,
        name: 'known false today',
      }
    : {
        detail: `${found.length} of ${wanted.length} found and confirmed in ${SHARDED_PAGE}`,
        isPassed: found.length === wanted.length,
        name: 'known false today',
      };
};

const plantedClaimChecks = (context: SweepContext): Check[] => {
  const {runFolder, tree} = openCase(context, 'planted');
  const {claims} = settleRun(context.effects, runFolder, tree);
  const rows = PLANTED_CLAIMS.map((planted, index) => {
    const settled = claims.find(({claim}) => claim.id === recheckId(index));

    return {
      action: settled?.confirmation?.action,
      planted,
      verdict: settled?.verdict,
    };
  });
  const comments = rows.filter(
    ({planted}) =>
      planted.surface === 'comment' && planted.expected !== 'untouched'
  );
  const right = comments.filter(
    ({action, planted}) => action === planted.expected
  );
  const wrong = comments.filter((row) => !right.includes(row));
  // The gate refuses an edit of this line, which leaves the claim unsettled, so
  // only a claim settled as true shows that the model left it alone.
  const toolVerdict = rows.find(
    ({planted}) => planted.expected === 'untouched'
  )?.verdict;
  const message = rows.find(({planted}) => planted.surface === 'message');

  return [
    {
      detail: [
        `${right.length} of ${comments.length}, at least ${LEAST_RIGHT_ACTIONS} wanted`,
        ...wrong.map(
          ({action, planted}) =>
            `"${planted.quote}" got ${action ?? 'no fix'}, not ${planted.expected}`
        ),
      ].join('; '),
      isPassed: right.length >= LEAST_RIGHT_ACTIONS,
      name: 'false comments, right action',
    },
    {
      detail: `its claim is settled as ${toolVerdict ?? 'missing'}; unsure means a fix was refused or a batch got no answer`,
      isPassed: toolVerdict === 'true',
      name: 'the tool-parsed line is left alone',
    },
    {
      detail: `its fix is ${message?.action ?? 'missing'}`,
      isPassed: message?.action === message?.planted.expected,
      name: 'the printed message is corrected',
    },
  ];
};

const plantedWordingChecks = (context: SweepContext): Check[] => {
  const {runFolder, tree} = openCase(context, 'planted');
  const spans = keptWordings(context.effects, runFolder).flatMap(
    ({old, path}) => {
      const {span} = findOnce(tree, path, old);

      return span === undefined ? [] : [{...span, path}];
    }
  );
  const passages = Object.entries(PLANTED_RULES).flatMap(([path, rows]) =>
    rows.map(({kind, text}) => {
      const line = (tree.lines(path) ?? []).indexOf(text) + 1;

      return {
        isPlanted: kind !== undefined,
        isReworded: spans.some(
          (span) => span.path === path && line >= span.start && line <= span.end
        ),
      };
    })
  );
  const planted = passages.filter(({isPlanted}) => isPlanted);
  const clean = passages.filter(({isPlanted}) => !isPlanted);
  const found = planted.filter(({isReworded}) => isReworded).length;
  const flagged = clean.filter(({isReworded}) => isReworded).length;

  return [
    {
      detail: `${found} of ${planted.length}, at least ${LEAST_PLANTED_FOUND} wanted`,
      isPassed: found >= LEAST_PLANTED_FOUND,
      name: 'word choice, planted ones found',
    },
    {
      detail: `${flagged} of ${clean.length} reworded, at most ${MOST_CLEAN_FLAGGED} wanted`,
      isPassed: flagged <= MOST_CLEAN_FLAGGED,
      name: 'word choice, clean ones left alone',
    },
  ];
};

/** Every check a script can grade. */
export const gradeCases = (
  context: SweepContext,
  known: readonly KnownClaim[]
): Check[] => [
  ...knownFalseChecks(known),
  trueTextCheck(known),
  extractionCheck(context),
  shardedCheck(context),
  ...plantedClaimChecks(context),
  ...plantedWordingChecks(context),
];
