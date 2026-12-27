/**
 * What a fixer undid to get a failing gate step past: which entry it gave up,
 * and whether the rest of the round's fixes are still in the tree.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {findingClass, isFixEntry} from './fix-entry.js';
import {generatedPaths, isRebuiltBy} from './fix-generated.js';
import type {FixerEntry, FixSession} from './fix-session.js';
import {
  changedPaths,
  readResult,
  restoreFromTree,
  writeWorkingTree,
} from './fix-session.js';
import {hunksBetween, lineAt} from './line-shift.js';
import type {Finding} from './state.js';
import {logEvent} from './state.js';
import {gitText} from './step-helpers.js';

// The reason prefix `fixer-gate.md` and `fixer-gate-undo.md` ask for.
const UNDONE_PREFIX = 'gate:';

/** The entries and the tree a gate repair starts from. */
export type BeforeRepair = {
  entries: readonly FixerEntry[];
  /** Undefined with fewer than two standing fixes, or when git could not write it, which abandons a round that undoes one of several. */
  tree?: string;
};

const claimedPaths = (session: FixSession, entry: FixerEntry): string[] =>
  entry.changedPaths.length > 0 ?
    entry.changedPaths
  : session.targets
      .filter((target) => findingClass(target) === entry.findingClass)
      .map(({file}) => file);

/** The entries of the round's fixes that no drop has taken out. */
export const standingFixes = (session: FixSession): FixerEntry[] => {
  const dropped = new Set(session.dropped?.findings.map(findingClass));

  return (readResult(session)?.entries ?? []).filter(
    (entry) => isFixEntry(entry) && !dropped.has(entry.findingClass)
  );
};

/** Reads what a gate repair may undo, before the fixer is asked for it. */
export const beforeRepair = (session: FixSession): BeforeRepair => {
  const entries = standingFixes(session);

  // With one fix or none, an undo leaves no other fix to lose.
  if (entries.length < 2) return {entries};

  const written = writeWorkingTree(
    session.context,
    path.join(session.folder, `index-repair-${session.attempts}`)
  );

  return 'error' in written ? {entries} : {entries, tree: written.tree};
};

/** What became of a kept finding's change: `unknown` when a hunk went and its owner cannot be told. */
type ChangeState = 'kept' | 'lost' | 'unknown';

type Claim = {
  file: string;
  finding: Finding;
  /** Whether the finding's entry is the only kept one claiming `file`. */
  isSoleClaimant: boolean;
};

type Undo = {
  /** The tree once the fix is undone. */
  after: string;
  before: string;
  /** Whether the finding's entry was undone or kept, so a hunk can be its own. */
  isOwner: (finding: Finding) => boolean;
  isUndone: (finding: Finding) => boolean;
  /** The files an undone entry claimed. */
  paths: ReadonlySet<string>;
};

// What the loss of one hunk, covering the lines `covering` cite, says of the
// claim's change.
const goneHunkState = (
  covering: readonly Finding[],
  {file, finding, isSoleClaimant}: Claim,
  undo: Undo
): ChangeState => {
  if (covering.includes(finding)) return 'lost';

  const isClaimedByUndone = undo.paths.has(file);

  if (covering.length > 0) {
    return !isClaimedByUndone && covering.every((one) => undo.isUndone(one)) ?
        'unknown'
      : 'kept';
  }

  return !isClaimedByUndone && isSoleClaimant ? 'lost' : 'unknown';
};

// What became of `finding`'s change in `file`. A hunk that went is charged to it
// when it covers a line the finding cites. One covering only other findings'
// lines is theirs, unless all of those were undone and no undone entry claimed
// the file. One covering no cited line is charged to it only when no other entry,
// kept or undone, claimed the file. Two fixes in one hunk cannot be told apart,
// so a hunk that is still there in any form counts as kept.
const changeState = (
  session: FixSession,
  claim: Claim,
  undo: Undo
): ChangeState => {
  const {context, targets} = session;
  const {file} = claim;
  const before = hunksBetween(context, {file, from: 'HEAD', to: undo.before});

  if (before?.length === 0) return 'kept';

  const after = hunksBetween(context, {
    file,
    from: 'HEAD',
    to: undo.after,
  });

  if (before === undefined || after === undefined || after.length === 0) {
    return 'lost';
  }

  const head = gitText(context, 'rev-parse', 'HEAD');
  const cited = targets.flatMap((target) => {
    const line =
      target.file === file && undo.isOwner(target) ?
        lineAt(context, {raisedAt: head, ...target}, head)
      : undefined;

    return line === undefined ? [] : [{line, target}];
  });
  const gone = before.filter(
    ({removed, start}) =>
      !after.some(
        (other) =>
          other.start <= start + removed && start <= other.start + other.removed
      )
  );

  const states = gone.map(({removed, start}) => {
    // An insertion (nothing removed) sits between `start` and the line after it.
    const last = removed === 0 ? start + 1 : start + removed - 1;
    const covering = cited
      .filter(({line}) => line >= start && line <= last)
      .map(({target}) => target);

    return goneHunkState(covering, claim, undo);
  });

  if (states.includes('lost')) return 'lost';

  return states.includes('unknown') ? 'unknown' : 'kept';
};

// A bundle whose inputs all went back still holds the undone code, and the
// gate rebuilds it only for a changed input.
const restoreStaleBundles = (session: FixSession): void => {
  const changed = changedPaths(session.context);
  const bundles = generatedPaths(session.context, changed);

  if (bundles === undefined) {
    const reason = 'git could not read which changed files are generated';

    throw new FixAbandoned(`gate: ${reason}`, reason);
  }

  const sources = changed.filter((file) => !bundles.includes(file));
  const stale = bundles.filter((bundle) => !isRebuiltBy(bundle, sources));

  if (stale.length > 0) restoreFromTree(session, 'HEAD', stale);
};

/**
 * After a gate repair: puts back to HEAD each file only an undone entry
 * claimed, and marks every other finding whose change is proven to have gone
 * with it (`FixSession.lostToUndo`), which the commit then leaves open instead
 * of fixed. When that cannot be told for one of them, or the undo cannot stand,
 * it abandons the fix with an `undone-fix` guard naming the undone findings.
 */
export const settleUndone = (
  session: FixSession,
  {entries, tree}: BeforeRepair
): void => {
  const now = readResult(session)?.entries ?? [];
  const undone = entries.filter((entry) =>
    now.some(
      ({disposition, findingClass: name, reason}) =>
        name === entry.findingClass &&
        disposition === 'cannot_fix' &&
        reason.trimStart().startsWith(UNDONE_PREFIX)
    )
  );

  if (undone.length === 0) return;

  const undoneClasses = new Set(undone.map((entry) => entry.findingClass));
  const isUndone = (finding: Finding): boolean =>
    undoneClasses.has(findingClass(finding));
  const abandon = (reason: string): FixAbandoned =>
    new FixAbandoned(`gate: ${reason}`, reason, {
      findingIds: session.targets.filter(isUndone).map(({id}) => id),
      kind: 'undone-fix',
    });

  // A security test written for the round would stay without the code it
  // proves, so the round resets with its tests, as `planDrop` refuses to
  // separate a fix here.
  if (session.hasSecurityWork === true || session.writers.size > 0) {
    throw abandon('a fix could not be undone apart from its security tests');
  }

  const kept = standingFixes(session);
  const keptPaths = new Set([
    ...kept.flatMap((entry) => claimedPaths(session, entry)),
    ...entries
      .filter((entry) => !undone.includes(entry))
      .flatMap((entry) => claimedPaths(session, entry)),
  ]);
  const paths = new Set(
    undone.flatMap((entry) => claimedPaths(session, entry))
  );
  const changed = changedPaths(session.context);
  const left = [...paths].filter(
    (file) => !keptPaths.has(file) && changed.includes(file)
  );

  if (left.length > 0) restoreFromTree(session, 'HEAD', left);

  restoreStaleBundles(session);

  if (undone.length === entries.length) return;

  const written = writeWorkingTree(
    session.context,
    path.join(session.folder, `index-undone-${session.attempts}`)
  );

  if (tree === undefined || 'error' in written) {
    throw abandon('git could not show what an undone fix took with it');
  }

  const keptClasses = new Set(kept.map((entry) => entry.findingClass));
  const undo: Undo = {
    after: written.tree,
    before: tree,
    isOwner: (finding) =>
      isUndone(finding) || keptClasses.has(findingClass(finding)),
    isUndone,
    paths,
  };
  const isSoleClaimant = (file: string): boolean =>
    kept.filter((entry) => claimedPaths(session, entry).includes(file))
      .length === 1;

  const lost = session.lostToUndo ?? new Set<Finding>();

  for (const finding of session.targets) {
    const entry = kept.find(
      (one) => one.findingClass === findingClass(finding)
    );
    const files = entry === undefined ? [] : claimedPaths(session, entry);
    const states = files.map((file) =>
      changeState(
        session,
        {file, finding, isSoleClaimant: isSoleClaimant(file)},
        undo
      )
    );

    if (states.includes('lost')) {
      lost.add(finding);
    } else if (states.includes('unknown')) {
      throw abandon('an undone fix could not be told apart from a kept one');
    }
  }

  session.lostToUndo = lost;
  logEvent(session.context, {
    kind: 'fix-undone',
    lost: [...lost].map(({id}) => id).join(', '),
    round: session.round,
    undone: undone.map((entry) => entry.findingClass).join(', '),
  });
};
