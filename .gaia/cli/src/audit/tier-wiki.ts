/**
 * Whether the whole branch is a wiki wording change, so a default run checks
 * its wording and runs no code review. Every changed path must be a wiki page
 * proven prose only (a new `updated:` date allowed), Markdown under
 * `wiki/meta/`, or the wiki state file with new values alone. Whatever cannot
 * be read refuses, which leaves the wider audit.
 */
import {changedPaths, globMatcher} from './path-classes.js';
import type {PathClassesResult} from './path-classes.js';
import {whyNotProse} from './prose-only.js';
import {isProseSummary} from './prose-summary.js';
import {isCodeReviewed, newestFirst} from './record.js';
import type {AuditRecord} from './record.js';
import type {FlowContext} from './state.js';
import {isRecord, parseJson, showAt} from './step-helpers.js';
import {fullAuditNeeds} from './tier-paths.js';
import {whyBesideTest, whyModesUnprovable} from './tier-prose.js';
import type {NarrowPlan} from './tier.js';

const WIKI = 'wiki/';
// `/gaia-wiki` rewrites its reports whole, tables included, so no proof of
// unchanged structure could pass one.
const REPORTS = 'wiki/meta/';

export const STATE_FILE = 'wiki/.state.json';

/** Whether two JSON values differ only in the values their keys hold, each of the type it had. */
const isSameShape = (before: unknown, after: unknown): boolean => {
  if (isRecord(before) && isRecord(after)) {
    const keys = Object.keys(before);

    return (
      keys.length === Object.keys(after).length &&
      keys.every(
        (key) =>
          Object.hasOwn(after, key) && isSameShape(before[key], after[key])
      )
    );
  }

  if (typeof before === 'object' || typeof after === 'object') {
    return JSON.stringify(before) === JSON.stringify(after);
  }

  return typeof before === typeof after;
};

const whyNotNewValues = (
  before: string | undefined,
  after: string | undefined
): string | undefined => {
  const [old, current] = [before, after].map((text) => parseJson(text ?? ''));

  return isRecord(old) && isRecord(current) && isSameShape(old, current) ?
      undefined
    : `${STATE_FILE} changes more than the values of its keys, or does not parse`;
};

/**
 * Why a file's own text is not proven wiki wording, if it is not. Outside
 * `wiki/meta/`, an added or deleted page never is: the merge base's list of
 * executed pages cannot name a new one.
 */
const whyNotWikiWording = (
  context: FlowContext,
  file: string
): string | undefined => {
  if (file.startsWith(REPORTS) && file.endsWith('.md')) return undefined;

  const after = showAt(context, 'HEAD', file);
  const before = showAt(context, context.base, file);

  if (file === STATE_FILE) return whyNotNewValues(before, after);

  return before === undefined || after === undefined ?
      `${file} is added or deleted, or cannot be read`
    : whyNotProse({after, before, file, isUpdatedDateAllowed: true});
};

/** Why an earlier run's record needs a code review, if it does. */
const whyNotReread = (
  own: AuditRecord,
  records: readonly AuditRecord[]
): string | undefined => {
  const {
    findings,
    park,
    replaced_findings: replaced = park?.findings ?? [],
    replaced_unreadable: isReplacedUnreadable,
    written_at: writtenAt,
  } = own;

  if (findings === undefined) {
    return 'an earlier record does not say what it left standing';
  }

  // A clean code review counts even after its record was replaced. The one
  // this record replaced came before it, so it settles nothing this one holds.
  const reviewAges = records
    .flatMap((record) => [
      ...(record.verdict === 'clean' && isCodeReviewed(record) ?
        [record.written_at]
      : []),
      ...(record === own || record.replaced_review_at === undefined ?
        []
      : [record.replaced_review_at]),
    ])
    .map((reviewedAt) => reviewedAt.localeCompare(writtenAt));
  // A `fixed` outcome is the fixer's claim, which counts once that run or a
  // later one reviewed code and ended clean. That proves what this record
  // replaced too.
  const isProven = reviewAges.some((age) => age >= 0);
  // A finding left standing needs a later review, whose own record names it
  // when it still stands.
  const isReviewedLater = reviewAges.some((age) => age > 0);

  if (isReplacedUnreadable === true && !isProven) {
    return 'an earlier run replaced a record that could not be read or does not say what it left';
  }

  const unsettled = [
    ...findings.filter(({outcome}) =>
      outcome === 'fixed' ? !isProven : !isReviewedLater
    ),
    ...(isProven ? [] : replaced),
  ];

  // The check reads the whole branch again, so it needs no wording finding
  // carried to it; nothing on this route would read any other kind again.
  return unsettled.every(({summary}) => isProseSummary(summary)) ? undefined : (
      'an earlier run left a finding unsettled that is not about wording'
    );
};

const whyNotWikiBranch = (
  context: FlowContext,
  {
    executedWiki,
    instruction,
    paths,
    records,
  }: {
    executedWiki: readonly string[];
    instruction: readonly string[];
    paths: readonly string[];
    records: readonly AuditRecord[];
  }
): string | undefined => {
  for (const record of records) {
    const why = whyNotReread(record, records);

    if (why !== undefined) return why;
  }

  // The names first: they refuse most branches, and cost no git call.
  const outside = paths.find((file) => !file.startsWith(WIKI));

  if (outside !== undefined) return `${outside} is not a wiki file`;

  const isFollowed = globMatcher([...executedWiki, ...instruction]);
  const followed = paths.find((file) => isFollowed(file));

  if (followed !== undefined) {
    return `${followed} is an instruction file, or a page whose steps Claude executes`;
  }

  const modes = whyModesUnprovable(context, {ancestor: context.base, paths});

  if (modes !== undefined) return modes;

  for (const file of paths) {
    const why = whyNotWikiWording(context, file);

    if (why !== undefined) return why;
  }

  return (
    whyBesideTest(context, paths) ?? fullAuditNeeds(context, paths)[0]?.reason
  );
};

/**
 * The rows the newest finished run recorded that a wording check of the whole
 * branch cannot raise again: all but the prose check's own.
 */
const leftoversToKeep = (
  records: readonly AuditRecord[]
): NonNullable<AuditRecord['leftovers']> => {
  // An interrupted run's record keeps the park it replaced in `park`.
  const [newest] = newestFirst(records).flatMap((record) =>
    record.verdict === 'interrupted' ? (record.park ?? []) : record
  );

  return (newest?.leftovers ?? []).filter(
    (row) => !row.class.startsWith('audit-prose-')
  );
};

/** The plan that checks the wording of the whole branch from its merge base. */
export const wholeBranchPlan = (
  base: string,
  {
    reason,
    ...rest
  }: Partial<Pick<NarrowPlan, 'paths'>> &
    Pick<NarrowPlan, 'leftovers' | 'reason'>
): NarrowPlan => ({
  ancestor: base,
  isSpecialistSeed: false,
  isWholeBranch: true,
  paths: [],
  priorFindings: [],
  reason,
  tier: 'prose',
  ...rest,
});

type WikiPlanResult = {ok: false; why: string} | {ok: true; plan: NarrowPlan};

const refused = (why: string): WikiPlanResult => ({ok: false, why});

/**
 * The plan that checks the wording of the whole branch, or why the branch is
 * not one it can check. The merge base is HEAD's own, so a merge of the base
 * branch brings none of its changes into the range.
 */
export const planWikiWording = (
  context: FlowContext,
  {
    classes,
    records,
  }: {
    classes: PathClassesResult & {ok: true};
    records: readonly AuditRecord[];
  }
): WikiPlanResult => {
  const {executedWiki, instruction} = classes.classes;

  if (executedWiki === undefined || instruction.length === 0) {
    return refused(
      'the merge base lists no executed wiki pages, or no instruction files'
    );
  }

  const paths = changedPaths(context, `${context.base}...HEAD`);

  if (paths === undefined) {
    return refused('the changed paths could not be read');
  }

  if (paths.length === 0) return refused('the branch changes nothing');

  const why = whyNotWikiBranch(context, {
    executedWiki,
    instruction,
    paths,
    records,
  });

  if (why !== undefined) return refused(why);

  return {
    ok: true,
    plan: wholeBranchPlan(context.base, {
      leftovers: leftoversToKeep(records),
      paths,
      reason: 'the whole branch is wiki wording',
    }),
  };
};
