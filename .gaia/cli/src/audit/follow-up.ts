/**
 * Whether a follow-up check can settle what changed since a clean run, and
 * which kind: `settled` makes no model call, because the branch's own new
 * changes are none, or only comments and docs; `review` takes one review of
 * them. A catch-up that git merged by itself is no change of the branch's own,
 * whatever it brings in. A conflicted path is one, whatever it was resolved to.
 * Changes that cannot be read refuse, which leaves the run `tier.ts` plans.
 */
import {splitZStream} from '../util/git-z.js';
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {tryReadEnforcementPaths} from './fix-routing.js';
import {changedPaths} from './path-classes.js';
import {carriedFields} from './re-report.js';
import type {AuditRecord} from './record.js';
import {newestFirst} from './record.js';
import {signalPathMatcher} from './signal.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git} from './step-helpers.js';
import {fullAuditNeeds} from './tier-paths.js';
import {
  findSeed,
  hasUnreadStories,
  readPlanInputs,
  whySeedUnusable,
} from './tier.js';
import type {PlanOptions} from './tier.js';
import {whyUnread} from './unread-proof.js';

export type FollowUp = {
  /** The head the clean run left. */
  cleanHead: string;
  kind: 'review' | 'settled';
  /** The paths the branch itself changed since. */
  paths: string[];
  seed: AuditRecord;
};

type FollowUpResult = {followUp: FollowUp; ok: true} | {ok: false; why: string};

const refused = (why: string): FollowUpResult => ({ok: false, why});

// An entry for the change itself, which no review has to read.
const CHANGELOG = 'CHANGELOG.md';

// A run that settled without a review and then parked, as on CI, read nothing,
// so the clean run before it still stands.
const isParkedSettled = ({tier, verdict}: AuditRecord): boolean =>
  tier === 'settled' && verdict !== 'clean';

// A run that settles an earlier head's accept leaves no `accepted` of its own.
const holdsAcceptedFinding = (
  {state}: FlowContext,
  {findings = []}: AuditRecord
): boolean => {
  const accepts = settlingAccepts({
    everyAccept: [
      ...(state.everyAccept ?? []),
      ...(state.withheldAccepts ?? []),
    ],
    headAccepts: state.headAccepts,
  });

  return findings.some(
    ({id = '', ...prior}) =>
      prior.outcome !== 'fixed' &&
      isAcceptedFinding(accepts, {
        ...carriedFields({...prior, id}),
        category: '',
        failureScenario: '',
        notes: [],
        outcome: 'recorded',
      })
  );
};

/** The clean record to start from, or why there is none. */
const cleanSeed = (
  context: FlowContext,
  {driver, records, route}: PlanOptions & {records: readonly AuditRecord[]}
): {seed: AuditRecord} | {why: string} => {
  const counted = records.filter((record) => !isParkedSettled(record));
  const last = newestFirst(counted).find(
    ({verdict}) => verdict !== 'interrupted'
  );
  const seed = findSeed(context, {driver, records: counted});

  if (seed === undefined || seed !== last || seed.verdict !== 'clean') {
    return {
      why: 'the last run did not end clean on an earlier commit of this branch',
    };
  }

  // An accept is only a ruling once the code moves on.
  if ((seed.accepted ?? []).length > 0 || holdsAcceptedFinding(context, seed)) {
    return {
      why: 'the last run ended clean by a person accepting its findings',
    };
  }

  if (
    records.some(
      (record) =>
        record.replaced_break_unread === true &&
        record.written_at.localeCompare(seed.written_at) > 0
    )
  ) {
    return {why: "a newer record may hide a break of an audit's own fix"};
  }

  const why = whySeedUnusable(seed, {records, route});

  return why === undefined ? {seed} : {why};
};

const isAncestorOf = (
  context: FlowContext,
  ancestor: string,
  head: string
): boolean =>
  git(context, 'merge-base', '--is-ancestor', ancestor, head).exitCode === 0;

/**
 * The tree git alone makes of the clean head and the merge base, conflict
 * markers included, and the paths it conflicts on. A modify/delete or binary
 * conflict leaves no marker, so that tree alone does not show how it was
 * resolved. Undefined when git cannot make it.
 */
const caughtUpTree = (
  context: FlowContext,
  cleanHead: string
): undefined | {conflicted: string[]; tree: string} => {
  if (isAncestorOf(context, context.base, cleanHead)) {
    return {conflicted: [], tree: cleanHead};
  }

  const merged = git(
    context,
    'merge-tree',
    '--write-tree',
    '--name-only',
    '--no-messages',
    '-z',
    cleanHead,
    context.base
  );
  // The tree, then each conflicted path. Exit 1 is a conflict.
  const [tree = '', ...conflicted] = splitZStream(merged.stdout);

  return merged.exitCode > 1 || !/^[0-9a-f]{40,64}$/.test(tree) ?
      undefined
    : {conflicted, tree};
};

/** The paths both the branch and what the base branch brought in since `cleanHead` change; undefined when git cannot list them. */
const changedByBoth = (
  context: FlowContext,
  cleanHead: string
): string[] | undefined => {
  const fork = git(context, 'merge-base', cleanHead, context.base);

  if (fork.exitCode !== 0) return undefined;

  const incoming = changedPaths(
    context,
    `${fork.stdout.trim()}..${context.base}`
  );
  const now = changedPaths(context, `${context.base}...HEAD`);
  const before = changedPaths(context, `${context.base}...${cleanHead}`);

  if (incoming === undefined || now === undefined || before === undefined) {
    return undefined;
  }

  const ofBranch = new Set([...before, ...now]);

  return incoming.filter((file) => ofBranch.has(file));
};

// A proof that cannot answer proves nothing.
const isProven = (
  context: FlowContext,
  before: string,
  paths: readonly string[]
): boolean => {
  if (paths.length === 0) return true;

  try {
    const why = whyUnread(
      {before, effects: context.effects, head: 'HEAD', root: context.root},
      paths,
      {isClassNameCode: true, withLists: (check) => check(context)}
    );

    if (why !== undefined) logEvent(context, {kind: 'follow-up-unproven', why});

    return why === undefined;
  } catch (error) {
    logEvent(context, {
      kind: 'follow-up-unproven',
      why: error instanceof Error ? error.message : String(error),
    });

    return false;
  }
};

/** Plans the follow-up check, before the run's first model call. */
export const planFollowUp = (
  context: FlowContext,
  {driver, route}: PlanOptions
): FollowUpResult => {
  if (context.isWordingAsked === true) {
    return refused('a wording check was asked for');
  }

  if (hasUnreadStories(context)) {
    return refused('the tests of a story file cannot be read');
  }

  const read = readPlanInputs(context);

  if (!read.ok) return refused(read.why);

  const found = cleanSeed(context, {
    driver,
    records: read.inputs.records,
    route,
  });

  if ('why' in found) return refused(found.why);

  const {seed} = found;
  const cleanHead = seed.head;

  // Another base branch can widen the diff to code no run has read.
  if (!isAncestorOf(context, seed.base, context.base)) {
    return refused('the pull request has another base than the clean run read');
  }

  const caughtUp = caughtUpTree(context, cleanHead);
  const changed =
    caughtUp === undefined ? undefined : (
      changedPaths(context, `${caughtUp.tree}..HEAD`)
    );
  const shared = changedByBoth(context, cleanHead);

  if (caughtUp === undefined || changed === undefined || shared === undefined) {
    return refused('the changes since the clean run could not be read');
  }

  // Conflicted, yet as git left it: the branch's patch changed with no delta.
  const unmarked = caughtUp.conflicted.filter(
    (file) => file !== CHANGELOG && !changed.includes(file)
  );
  const paths = [...changed.filter((file) => file !== CHANGELOG), ...unmarked];
  const [need] = fullAuditNeeds(context, [
    ...new Set([...paths, ...shared.filter((file) => file !== CHANGELOG)]),
  ]);

  if (need !== undefined) return refused(need.reason);

  // Only the normal rerun can turn into the specialist audit by itself.
  if (
    context.isUnattendedAutonomy &&
    paths.some(signalPathMatcher(context, tryReadEnforcementPaths(context)))
  ) {
    return refused(
      'a new change is on a path that asks for a specialist audit'
    );
  }

  const kind =
    unmarked.length === 0 && isProven(context, caughtUp.tree, paths) ?
      'settled'
    : 'review';

  if (kind === 'review' && route === 'specialist') {
    return refused('a specialist audit reads the new changes itself');
  }

  return {followUp: {cleanHead, kind, paths, seed}, ok: true};
};
