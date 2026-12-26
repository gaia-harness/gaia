/**
 * Whether the whole branch is a wiki wording change, so a default run checks
 * its wording and runs no code review. Every changed path must be a wiki page
 * proven prose only (a new `updated:` date allowed), Markdown under
 * `wiki/meta/`, or the wiki state file with new values alone. Whatever cannot
 * be read refuses, which leaves the wider audit.
 */
import path from 'node:path';
import {changedPaths, globMatcher} from './path-classes.js';
import type {PathClassesResult} from './path-classes.js';
import {whyNotProse} from './prose-only.js';
import {isProseSummary} from './prose-summary.js';
import {auditRecordSchema, newestFirst, recordDirectory} from './record.js';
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

// A wording check marks its record `reviewed`, yet reads no code.
const isCodeReviewed = ({reviewed, tier}: AuditRecord): boolean =>
  tier !== 'prose' && reviewed === true;

/** Why an earlier run's record needs a code review, if it does. */
const whyNotReread = (
  record: AuditRecord,
  records: readonly AuditRecord[]
): string | undefined => {
  const {findings, park, tier, verdict, written_at: writtenAt} = record;

  if (findings === undefined) {
    return 'an earlier record does not say what it left standing';
  }

  // The check reads the whole branch again, so it needs no wording finding
  // carried to it; nothing on this route would read any other kind again. A
  // `fixed` outcome is the fixer's claim, which counts once that run or a later
  // one reviewed code and ended clean.
  const isFixProven = records.some(
    (later) =>
      later.verdict === 'clean' &&
      isCodeReviewed(later) &&
      later.written_at.localeCompare(writtenAt) >= 0
  );

  // A rerun on a person's accepts reviews nothing, and its record replaces the
  // parked one at that head, a claimed fix included. An interrupted run's record
  // keeps what it replaced in `park`.
  if (
    tier !== 'prose' &&
    verdict !== 'interrupted' &&
    !isCodeReviewed(record) &&
    !isFixProven
  ) {
    return 'an earlier run records no finished code review, so it may have replaced a claimed fix';
  }

  return (
      [...findings, ...(park?.findings ?? [])].every(
        ({outcome, summary}) =>
          (outcome === 'fixed' && isFixProven) || isProseSummary(summary)
      )
    ) ?
      undefined
    : 'an earlier run left a finding unsettled that is not about wording';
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

/**
 * Whether `record` is a wording check of the whole branch, which reviewed no
 * code: the only run planned from the merge base itself as a `prose` one.
 */
export const isWholeWordingRecord = ({
  ancestor,
  base,
  tier,
}: AuditRecord): boolean => tier === 'prose' && ancestor === base;

/**
 * The tier a rerun that a person's accepts end records when the park at `head`
 * is a wording check of the whole branch: recorded as a code run's, it would
 * turn the route off. None when that park claims a fix to another finding,
 * which the rerun's record drops.
 */
export const acceptedWordingPlan = (
  {effects, mainRoot, pr}: Pick<FlowContext, 'effects' | 'mainRoot' | 'pr'>,
  head: string
): NarrowPlan | undefined => {
  const parsed = auditRecordSchema.safeParse(
    parseJson(
      effects.readFile(
        path.join(recordDirectory(mainRoot), `record-${head}.json`)
      ) ?? ''
    )
  );

  if (!parsed.success || parsed.data.pr !== pr) return undefined;

  const {ancestor, findings = []} = parsed.data;
  const isFixClaimed = findings.some(
    ({outcome, summary}) => outcome === 'fixed' && !isProseSummary(summary)
  );

  return (
      ancestor === undefined ||
        !isWholeWordingRecord(parsed.data) ||
        isFixClaimed
    ) ?
      undefined
    : {
        ancestor,
        isSpecialistSeed: false,
        isWholeBranch: true,
        paths: [],
        priorFindings: [],
        reason: 'a person accepted every finding the wording check stopped on',
        tier: 'prose',
      };
};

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
    plan: {
      ancestor: context.base,
      isSpecialistSeed: false,
      isWholeBranch: true,
      leftovers: leftoversToKeep(records),
      paths,
      priorFindings: [],
      reason: 'the whole branch is wiki wording',
      tier: 'prose',
    },
  };
};
