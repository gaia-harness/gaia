/** The calls that settle what was found: the second look, the confirm and the meaning check. */
import {gateConfirmations, gateRejudgements} from './gates.js';
import {groupBy} from './group-by.js';
import {readWordingLedger} from './ledger-store.js';
import {readRun, readStart} from './run-record.js';
import {
  claimsToJudge,
  claimsToRepeat,
  doubtful,
  foundWordings,
  readJudgments,
} from './settle.js';
import {bySize, toBatches} from './stage-batches.js';
import {planStage} from './stage-plan.js';
import {isIn} from './sweep-context.js';
import type {SweepContext, Text} from './sweep-context.js';
import type {Tree} from './tree.js';
import type {Claim, Rejudgement, WordingToCheck} from './types.js';
import {findOnce, gateWordingChecks} from './wording.js';

const BATCH_REJUDGEMENTS = 30;
const BATCH_CONFIRMATIONS = 15;
const BATCH_WORDING_CHECKS = 20;

/** The second look, or with `isRepeat` the one repeat of it for what it did not hold false. */
export const rejudgeBatches = (
  {effects, runFolder}: SweepContext,
  tree: Tree,
  {isRepeat, text}: {isRepeat: boolean; text: Text}
) => {
  const stage =
    isRepeat ? (`rejudge-late-${text}` as const) : (`rejudge-${text}` as const);
  const inDoubt = doubtful(
    claimsToJudge(effects, runFolder, tree).filter(isIn(text)),
    readJudgments(effects, runFolder)
  );

  return toBatches(
    planStage(effects, runFolder, {
      rows: isRepeat ? claimsToRepeat(effects, runFolder, inDoubt) : inDoubt,
      split: bySize(BATCH_REJUDGEMENTS),
      stage,
    }),
    stage,
    {
      brief: 'rejudge',
      gate: (asked, answer) =>
        gateRejudgements(asked as readonly Claim[], answer, tree),
      model: 'sonnet',
      root: tree.root,
    }
  );
};

type HeldClaim = Claim & {rv: Rejudgement};

export const confirmBatches = (
  {effects, runFolder}: SweepContext,
  tree: Tree,
  {current, text}: {current: Tree; text: Text}
) => {
  const {rejudgements} = readJudgments(effects, runFolder);
  const rows = claimsToJudge(effects, runFolder, tree)
    .filter(isIn(text))
    .flatMap((claim): HeldClaim[] => {
      const rv = rejudgements.get(claim.id);

      return rv === undefined || rv.verdict === 'drop' ? [] : [{...claim, rv}];
    });

  return toBatches(
    planStage(effects, runFolder, {
      rows,
      split: bySize(BATCH_CONFIRMATIONS),
      stage: `confirm-${text}`,
    }),
    `confirm-${text}`,
    {
      brief: 'confirm',
      gate: (asked, answer) =>
        gateConfirmations(asked as readonly Claim[], answer, current),
      model: 'opus',
      root: current.root,
    }
  );
};

type Span = {end: number; start: number};

const overlaps = (a: Span, b: Span): boolean =>
  a.start <= b.end && b.start <= a.end;

/** The rewordings still worth checking, each with the facts its old text states. */
const wordingsToCheck = (
  {effects, mainRoot, runFolder}: SweepContext,
  tree: Tree,
  current: Tree
): WordingToCheck[] => {
  const fixes = [
    ...readJudgments(effects, runFolder).confirmations.entries(),
  ].flatMap(([id, {old, verdict}]) =>
    verdict === 'drop' || !old ? [] : [{id, old}]
  );
  const claims = [
    ...claimsToJudge(effects, runFolder, tree),
    ...readStart(effects, runFolder).kept.map((row, index) => ({
      ...row,
      id: `K${index + 1}`,
    })),
  ];
  const claimsByPath = groupBy(claims, (claim) => claim.path);
  const pathOf = new Map(claims.map((claim) => [claim.id, claim.path]));
  const fixedSpans = groupBy(
    fixes.flatMap(({id, old}) => {
      const file = pathOf.get(id) ?? '';
      const {span} = findOnce(current, file, old);

      return span === undefined ? [] : [{...span, file}];
    }),
    ({file}) => file
  );
  const rejected = new Set(
    readWordingLedger(effects, mainRoot, {
      root: tree.root,
      sha: readRun(effects, runFolder).commit,
    })
      .filter(({verdict}) => verdict === 'reject')
      .map((row) => `${row.path}\n${row.old}`)
  );

  return foundWordings(effects, runFolder).flatMap((row) => {
    const {span} = findOnce(current, row.path, row.old);
    const judged = findOnce(tree, row.path, row.old).span;

    if (
      span === undefined ||
      rejected.has(`${row.path}\n${row.old}`) ||
      fixedSpans.get(row.path)?.some((fixed) => overlaps(span, fixed))
    ) {
      return [];
    }

    return [
      {
        ...row,
        claims: (claimsByPath.get(row.path) ?? [])
          .filter(
            (claim) =>
              judged !== undefined &&
              claim.line >= judged.start &&
              claim.line <= judged.end
          )
          .map(({claim, id}) => ({claim, id})),
      },
    ];
  });
};

export const wordingCheckBatches = (
  context: SweepContext,
  tree: Tree,
  current: Tree
) =>
  toBatches(
    planStage(context.effects, context.runFolder, {
      rows: wordingsToCheck(context, tree, current),
      split: bySize(BATCH_WORDING_CHECKS),
      stage: 'wording-check',
    }),
    'wording-check',
    {
      brief: 'wording-check',
      gate: (asked, answer) =>
        gateWordingChecks(asked as readonly WordingToCheck[], answer),
      model: 'opus',
      root: current.root,
    }
  );
