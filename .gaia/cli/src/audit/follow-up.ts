/**
 * Whether a follow-up check can settle what changed since a clean run, and
 * which kind: `settled` makes no model call, because the branch's own new
 * changes are none, or only comments, docs and CLI bundles proven to be rebuilds
 * of their source; `review` takes one review of them. A catch-up that git merged
 * by itself is no change of the branch's own, whatever it brings in. One for
 * which `whyCatchUpUnseen` gives a reason refuses, as do changes that cannot be
 * read, which leaves the run `tier.ts` plans.
 */
import {CLI_BUNDLES} from './bundle-check.js';
import {tryReadEnforcementPaths} from './fix-routing.js';
import {changedPaths} from './path-classes.js';
import type {AuditRecord} from './record.js';
import {newestFirst} from './record.js';
import {signalPathMatcher} from './signal.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git} from './step-helpers.js';
import {fullAuditNeeds, whyChangesNeedFullReview} from './tier-paths.js';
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
  /** What a review of those changes diffs from (`ownChangesSince`). */
  reviewFrom: string;
  seed: AuditRecord;
};

type FollowUpResult = {followUp: FollowUp; ok: true} | {ok: false; why: string};

const refused = (why: string): FollowUpResult => ({ok: false, why});

// An entry for the change itself, which no review of code has to read; the PR
// review gets it through `isChangelogKept`.
const CHANGELOG = 'CHANGELOG.md';

// A run that settled without a review and then parked, as on CI, read nothing,
// so the clean run before it still stands.
const isParkedSettled = ({tier, verdict}: AuditRecord): boolean =>
  tier === 'settled' && verdict !== 'clean';

// Any accept may be why a run ended clean. One that a model call read as a
// ruling can drop its finding, leaving neither it nor `accepted` in the record.
const hasRecordedAccept = ({state}: FlowContext): boolean =>
  [state.everyAccept, state.headAccepts, state.withheldAccepts].some(
    (accepts = []) => accepts.length > 0
  );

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
  if ((seed.accepted ?? []).length > 0 || hasRecordedAccept(context)) {
    return {
      why: 'the last run may have ended clean by a person accepting findings',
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

type Merged = {conflicted: string[]; tree: string};

// The paths of git's conflict messages, each laid out as a path count, the
// paths, a type and a text. A directory rename split is named only here.
const conflictMessagePaths = (fields: readonly string[]): string[] => {
  const paths: string[] = [];
  let start = 0;

  while (start < fields.length - 1) {
    const typeAt = start + 1 + Number(fields[start]);

    if (fields[typeAt]?.startsWith('CONFLICT') === true) {
      paths.push(...fields.slice(start + 1, typeAt));
    }

    start = typeAt + 2;
  }

  return paths;
};

/** The tree git alone makes of two commits, and the paths that conflict. Undefined when git cannot make it. */
const mergeAlone = (
  context: FlowContext,
  ours: string,
  theirs: string
): Merged | undefined => {
  const merged = git(
    context,
    'merge-tree',
    '--write-tree',
    '--name-only',
    '-z',
    ours,
    theirs
  );
  // The tree, each conflicted path, an empty field, then git's messages. Exit 1
  // is a conflict.
  const [tree = '', ...fields] = merged.stdout.split('\0');
  const listEnd = fields.indexOf('');

  if (merged.exitCode > 1 || !/^[0-9a-f]{40,64}$/.test(tree)) return undefined;

  const conflicted = [
    ...fields.slice(0, listEnd),
    ...conflictMessagePaths(fields.slice(listEnd + 1)),
  ];

  // A conflict that names no path keeps the empty name, which no exemption
  // covers.
  return {
    conflicted:
      merged.exitCode === 1 && conflicted.length === 0 ? [''] : conflicted,
    tree,
  };
};

/** What git alone makes of `head` and the merge base. */
const catchUp = (context: FlowContext, head: string): Merged | undefined =>
  isAncestorOf(context, context.base, head) ?
    {conflicted: [], tree: head}
  : mergeAlone(context, head, context.base);

/** The paths that conflicted in each merge the branch made since `head`; undefined when git cannot say. */
const conflictedSince = (
  context: FlowContext,
  head: string
): string[] | undefined => {
  const listed = git(
    context,
    'rev-list',
    '--merges',
    '--parents',
    'HEAD',
    `^${head}`,
    `^${context.base}`
  );

  if (listed.exitCode !== 0) return undefined;

  const conflicted: string[] = [];

  for (const line of listed.stdout.split('\n').filter(Boolean)) {
    const [, ours = '', theirs = '', ...others] = line.split(' ');
    const merged =
      others.length > 0 ? undefined : mergeAlone(context, ours, theirs);

    if (merged === undefined) return undefined;

    conflicted.push(...merged.conflicted);
  }

  return conflicted;
};

/**
 * Why a review of the changes since `head` can miss part of a catch-up: a
 * conflict resolved to the branch's side drops what the base branch changed
 * there. The diff from `head` does not show it, and git's own merge
 * (`ownChangesSince`) is no clean text to diff from there: it holds conflict
 * markers, or one side alone. The changelog and the CLI bundles do not count: no
 * review of code has to read the one, which the PR review gets through
 * `isChangelogKept`, and the others are rebuilt from source files whose own
 * conflicts count.
 */
export const whyCatchUpUnseen = (
  context: FlowContext,
  head: string
): string | undefined => {
  // Nothing of the base branch came in since, so the diff from `head` shows all.
  if (isAncestorOf(context, context.base, head)) return undefined;

  const caughtUp = catchUp(context, head);
  const since = conflictedSince(context, head);

  if (caughtUp === undefined || since === undefined) {
    return 'the catch-up merge could not be read';
  }

  return (
      [...caughtUp.conflicted, ...since].some(
        (file) => file !== CHANGELOG && !CLI_BUNDLES.includes(file)
      )
    ) ?
      'the branch had a conflict with its base branch'
    : undefined;
};

/**
 * The branch's own changes since `head`, less `CHANGELOG.md` unless
 * `isChangelogKept`: the paths that differ from git's own merge of it and the
 * base branch, `from`, which is `head` itself when nothing came in. A file a
 * later commit put back to what it was before the catch-up differs from that
 * merge and not from `head`. Undefined when git cannot say.
 */
const ownChangesSince = (
  context: FlowContext,
  head: string,
  {isChangelogKept = false}: {isChangelogKept?: boolean} = {}
): undefined | {conflicted: string[]; from: string; paths: string[]} => {
  const caughtUp = catchUp(context, head);

  if (caughtUp === undefined) return undefined;

  const changed = changedPaths(context, `${caughtUp.tree}..HEAD`);

  return changed === undefined ? undefined : (
      {
        conflicted: caughtUp.conflicted,
        from: caughtUp.tree,
        paths: changed.filter((file) => isChangelogKept || file !== CHANGELOG),
      }
    );
};

/**
 * What a review handed the diff of `shown` from `head` has to be shown as well:
 * `ownChangesSince`, less each file whose diff from git's own merge would repeat
 * the one from `head`. No paths when nothing came in; undefined when git cannot
 * say. `from` holds conflict markers, or one side alone, in a
 * `conflicted` file.
 */
export const ownMergeDiffSince = (
  context: FlowContext,
  head: string,
  {
    isChangelogKept,
    shown,
  }: {isChangelogKept?: boolean; shown: readonly string[]}
): undefined | {conflicted: string[]; from: string; paths: string[]} => {
  const own = ownChangesSince(context, head, {isChangelogKept});

  if (own === undefined) return undefined;
  if (own.from === head) return {conflicted: [], from: head, paths: []};

  const mergeChanged = changedPaths(context, `${head}..${own.from}`);

  if (mergeChanged === undefined) return undefined;

  // Git's own merge holds what `head` does in each of these.
  const shownTwice = new Set(
    shown.filter((file) => !mergeChanged.includes(file))
  );

  return {
    conflicted: own.conflicted,
    from: own.from,
    paths: own.paths.filter((file) => !shownTwice.has(file)),
  };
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

  const own = ownChangesSince(context, cleanHead);
  const shared = changedByBoth(context, cleanHead);

  if (own === undefined || shared === undefined) {
    return refused('the changes since the clean run could not be read');
  }

  const {from: reviewFrom, paths} = own;
  const needs = fullAuditNeeds(context, [
    ...new Set([...paths, ...shared.filter((file) => file !== CHANGELOG)]),
  ]);
  const blocking = needs.find(
    ({protectedFile = ''}) => !CLI_BUNDLES.includes(protectedFile)
  );

  if (blocking !== undefined) return refused(blocking.reason);

  const unseen = whyCatchUpUnseen(context, cleanHead);

  if (unseen !== undefined) return refused(unseen);

  // Only the normal rerun can turn into the specialist audit by itself.
  if (
    context.isUnattendedAutonomy &&
    paths.some(signalPathMatcher(context, tryReadEnforcementPaths(context)))
  ) {
    return refused(
      'a new change is on a path that asks for a specialist audit'
    );
  }

  // Every need left is a CLI bundle, and one no rebuild proves refuses below.
  const bundles = new Set(needs.map(({protectedFile}) => protectedFile));
  const unproven = paths.filter((file) => !bundles.has(file));
  const kind = isProven(context, reviewFrom, unproven) ? 'settled' : 'review';

  if (kind === 'review' && route === 'specialist') {
    return refused('a specialist audit reads the new changes itself');
  }

  // Last, so a rebuild is paid for only when nothing else refuses.
  const unprovenBundle = whyChangesNeedFullReview(context, {
    needs,
    range: `${reviewFrom}..HEAD`,
  });

  if (unprovenBundle !== undefined) return refused(unprovenBundle);

  return {followUp: {cleanHead, kind, paths, reviewFrom, seed}, ok: true};
};
