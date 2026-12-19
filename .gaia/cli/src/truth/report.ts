/** What a run found, what it cost and what is left, as Markdown. */
import type {Effects} from '../audit/effects.js';
import {
  bootstrapUnseen,
  estimateStratum,
  summarizeEstimate,
} from './estimate.js';
import type {Capture} from './estimate.js';
import {readFixes} from './fix-store.js';
import {groupBy} from './group-by.js';
import {unreadFiles} from './ledger-store.js';
import {list, reportText, usd} from './markdown.js';
import {closedAtConfirm, openState} from './open-state.js';
import {leftToFind} from './projection.js';
import {claimFixes, wordingFixes} from './run-fixes.js';
import {judgedTree, readRun, readStart} from './run-record.js';
import {readSpend} from './run-store.js';
import {areaOf, isProse} from './scope.js';
import {
  foundWordings,
  openClaims,
  settledWordings,
  settleRun,
} from './settle.js';
import type {Judgments, SettledClaim, SettledWording} from './settle.js';
import type {SweepContext} from './sweep-context.js';
import {openTree} from './tree.js';
import type {Tree} from './tree.js';

type Confirmed = SettledClaim & {
  confirmation: NonNullable<SettledClaim['confirmation']>;
};

const largestGroups = <Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string
): [string, Row[]][] => {
  const entries = [...groupBy(rows, keyOf)];

  return entries.toSorted((a, b) => b[1].length - a[1].length);
};

const counts = <Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string
): string =>
  list(
    largestGroups(rows, keyOf).map(([key, held]) => `${key}: ${held.length}`)
  );

const spendSection = (effects: Effects, runFolder: string): string => {
  const {totalUsd, usdByStage} = readSpend(effects, runFolder);
  const called = Object.values(usdByStage).reduce((sum, cost) => sum + cost, 0);

  return list([
    ...Object.entries(usdByStage).map(
      ([stage, cost]) => `${stage}: ${usd(cost)}`
    ),
    `charged by hand (fix pull requests and audits): ${usd(totalUsd - called)}`,
    `total: ${usd(totalUsd)}`,
  ]);
};

/** Claims still waiting for a step, so an unfinished run never reads as a clean one. */
const unfinishedSection = (
  context: SweepContext,
  {
    claims,
    judgments,
    tree,
  }: {claims: readonly SettledClaim[]; judgments: Judgments; tree: Tree},
  wordings: readonly SettledWording[]
): string => {
  const {effects, runFolder} = context;

  const lineFor = (name: string, isOwn: (stratum: string) => boolean) => {
    const own = claims.filter(({claim}) => isOwn(claim.stratum));
    const {held, unjudged, waiting} = openClaims(own, judgments);

    return `${name}: ${unjudged.length} of ${own.length} claims not judged, ${waiting.length} doubtful ones not judged again, ${held.length} held false and not confirmed`;
  };
  const settled = new Set(wordings.map(({id}) => id));
  const unchecked = foundWordings(effects, runFolder).filter(
    ({id}) => !settled.has(id)
  );
  const unread = {
    extract: unreadFiles(context, tree, 'extract'),
    wording: unreadFiles(context, tree, 'wording'),
  };

  return list([
    lineFor('prose', isProse),
    lineFor('code text', (stratum) => !isProse(stratum)),
    `files not fully extracted: ${unread.extract.length}`,
    `files not read for wording: ${unread.wording.length}`,
    `rewordings found and not checked, some of them set aside because a fix covers them: ${unchecked.length}`,
  ]);
};

const calledFalse = (
  judgments: Judgments,
  {claim: {id}}: SettledClaim
): Capture => {
  const second = judgments.second.get(id);

  return [
    judgments.first.get(id)?.verdict === 'false',
    second === undefined ? null : second.verdict === 'false',
  ];
};

const estimateSection = (
  confirmed: readonly Confirmed[],
  judgments: Judgments,
  {
    closedCount,
    isOpen,
    seed,
  }: {closedCount: number; isOpen: boolean; seed: number}
): string => {
  const bar = (isBelowBar: boolean): string => {
    if (isOpen) return 'no verdict on the bar while the run is unfinished';

    const verdict = `${isBelowBar ? 'below' : 'not below'} the bar`;

    return closedCount === 0 ? verdict : (
        `${verdict}; claims closed without an answer, not in this figure: ${closedCount}`
      );
  };
  const captured = confirmed
    .map((row) => ({capture: calledFalse(judgments, row), row}))
    .filter(({capture}) => capture.includes(true));
  const strata = largestGroups(captured, ({row}) => row.claim.stratum).map(
    ([stratum, rows]) =>
      [stratum, estimateStratum(rows.map(({capture}) => capture))] as const
  );
  const {isBelowBar, unseen, unstable} = summarizeEstimate(
    Object.fromEntries(strata)
  );
  const isMeasured = strata.some(([, {isStable}]) => isStable);
  const range = bootstrapUnseen(
    largestGroups(captured, ({row}) => row.claim.path).map(([path, rows]) => ({
      captures: rows.map(({capture}) => capture),
      path,
      stratum: rows[0]?.row.claim.stratum ?? '',
    })),
    {seed}
  );

  return list([
    ...strata.map(([stratum, {isStable, recall, unseen: left}]) =>
      [
        `${stratum}: `,
        isStable ? `about ${left} unseen` : 'too few caught twice to estimate',
        ', one judge catches ',
        recall === null ? 'an unknown share' : `${Math.round(recall * 100)}%`,
      ].join('')
    ),
    isMeasured ?
      `all strata that can be estimated: about ${unseen} unseen, 5th to 95th percentile ${range.p05} to ${range.p95}, ${bar(isBelowBar)}`
    : 'all strata: cannot be estimated, too few falses were caught by both judges',
    `strata with falses but too few caught twice to estimate: ${unstable.length === 0 ? 'none' : unstable.join(', ')}`,
    `confirmed false, though neither first-round judge called them false: ${confirmed.length - captured.length}`,
    'claims no extraction found are not counted in any figure here',
  ]);
};

const scriptSection = (confirmed: readonly Confirmed[]): string => {
  const groups = largestGroups(
    confirmed.filter(({confirmation}) => confirmation.script_check === 'yes'),
    ({claim}) => claim.kind
  );

  return groups.length === 0 ?
      'None.'
    : groups
        .map(
          ([kind, rows]) =>
            `- ${kind}: ${rows.length}\n${rows
              .map(
                ({claim, confirmation}) =>
                  `  - ${claim.path}:${claim.line}: ${confirmation.script_compares ?? 'it does not say what to compare'}`
              )
              .join('\n')}`
        )
        .join('\n');
};

const fixSection = (effects: Effects, runFolder: string): string => {
  const fixes = readFixes(effects, runFolder);

  const areaOfRow = (
    kind: string,
    rows: readonly {id: string; path: string}[]
  ): string[] => {
    const done = rows.filter(({id}) => fixes[id]?.isDone === true).length;
    const byHand = rows.filter(({id}) => fixes[id]?.isDone === false);

    return [
      `${kind}: ${done} of ${rows.length} done, ${byHand.length} to finish by hand`,
      ...byHand.map(
        ({id, path}) => `${id} in ${path}: ${fixes[id]?.note ?? 'no note'}`
      ),
    ];
  };

  return list([
    ...areaOfRow('false statements', claimFixes(effects, runFolder)),
    ...areaOfRow('rewordings', wordingFixes(effects, runFolder)),
  ]);
};

const unsettledLine = (
  {claim}: SettledClaim,
  {confirmations}: Judgments,
  closed: ReadonlySet<unknown>
): string => {
  const place = `${claim.path}:${claim.line}: ${claim.claim}`;
  const answer = confirmations.get(claim.id);

  if (answer === undefined) {
    return `${place} (${closed.has(claim.id) ? 'closed without an answer' : 'no answer yet'})`;
  }

  return `${place} (${answer.gone ? 'gone' : 'unverifiable'}) ${answer.reason}`;
};

export const buildReport = (context: SweepContext): string => {
  const {effects, runFolder} = context;
  const record = readRun(effects, runFolder);
  const {kept, sampled} = readStart(effects, runFolder);
  const tree = openTree(effects, judgedTree(runFolder));
  const {claims, judgments} = settleRun(effects, runFolder, tree);
  const confirmed = claims.filter(
    (row): row is Confirmed => row.confirmation !== undefined
  );
  // From the answers, not `confirmed`: the confirm step may answer `drop` for a
  // claim and still flag a bug.
  const bugs = claims.flatMap(({claim}) => {
    const confirmation = judgments.confirmations.get(claim.id);

    return confirmation?.behavior_bug ? [{claim, confirmation}] : [];
  });
  const samples = new Set(sampled);
  const missed = confirmed.filter(({claim}) => samples.has(claim.id));
  const openSamples = new Set(
    Object.values(
      openClaims(
        claims.filter(({claim}) => samples.has(claim.id)),
        judgments
      )
    )
      .flat()
      .map(({id}) => id)
  ).size;
  const heldFalse = claims.filter(({claim: {id}}) => {
    const held = judgments.rejudgements.get(id);

    return held !== undefined && held.verdict !== 'drop';
  });
  const closed = closedAtConfirm(context);
  const wordings = settledWordings(effects, runFolder);
  const sections: [string, string][] = [
    ['Spend', spendSection(effects, runFolder)],
    [
      'Not finished',
      unfinishedSection(context, {claims, judgments, tree}, wordings),
    ],
    [
      'Cost to finish',
      `Finding has about ${usd(leftToFind(context, tree))} to go at the rates measured so far. Re-judging and confirming what it finds, the fix pull requests and their audits come on top.`,
    ],
    ['Confirmed false, by kind', counts(confirmed, ({claim}) => claim.kind)],
    [
      'Confirmed false, by area',
      counts(confirmed, ({claim}) => areaOf(claim.stratum)),
    ],
    ['Falses a script could have caught', scriptSection(confirmed)],
    [
      'Still unseen, by estimate',
      estimateSection(confirmed, judgments, {
        ...openState(context, {claims, judgments, tree}),
        seed: record.seed,
      }),
    ],
    [
      'What the change trigger misses',
      record.mode === 'changes' ?
        `${missed.length} of ${sampled.length - openSamples} sampled claims it would have skipped are false, and ${openSamples} of the ${sampled.length} sampled are still open. It skipped ${kept.length} more.`
      : 'Not measured: this run judged everything.',
    ],
    [
      'Held false, then dropped by the confirm step as needing no fix',
      list([
        `claims: ${heldFalse.filter(({verdict}) => verdict === 'true').length}`,
      ]),
    ],
    [
      'Held false, then not settled by the confirm step',
      list(
        heldFalse
          .filter(({verdict}) => verdict === 'unsure')
          .map((row) => unsettledLine(row, judgments, closed))
      ),
    ],
    [
      'Behavior bugs to file as issues',
      list(
        bugs.map(
          ({claim, confirmation}) =>
            `${claim.path}:${claim.line}: ${claim.claim} ${confirmation.reason}`
        )
      ),
    ],
    [
      'Rewordings, by the meaning check',
      counts(wordings, ({check, kind}) => `${kind}, ${check.verdict}`),
    ],
    ['Fixes', fixSection(effects, runFolder)],
  ];

  return reportText(
    `# Truth sweep ${record.id}\n\nMode ${record.mode}, commit ${record.commit}, cap ${usd(record.capUsd)}.`,
    sections
  );
};
