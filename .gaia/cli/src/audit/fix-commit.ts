/**
 * The end of a fix: the commit and push of the repair, then the fixer's
 * dispositions read back onto the findings it was given.
 */
import path from 'node:path';
import {splitZStream} from '../util/git-z.js';
import {settleDispute} from './brief-dispute.js';
import {didSuitePassOnIndex, recordCommitChecks} from './commit-checks.js';
import {isPolishReason} from './finding-notes.js';
import {FixAbandoned} from './fix-abandoned.js';
import {commitPaths} from './fix-declared.js';
import {findingClass} from './fix-entry.js';
import {pushFix} from './fix-push.js';
import type {FixerEntry, FixSession} from './fix-session.js';
import {readResult} from './fix-session.js';
import {runBoundedAsync} from './gate.js';
import {refuseMovedHead} from './head-check.js';
import {writeInstructions} from './isolation.js';
import {isSuiteLeftToCi, isSuiteOwedAgain} from './left-to-ci.js';
import {hunksBetween, shiftedLine} from './line-shift.js';
import {changedPaths} from './path-classes.js';
import type {Finding, FixRecord, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';
import {git, gitText, lines} from './step-helpers.js';
import {markSuiteOwed} from './suite-owed.js';

const auditCommitSubject = (label: string): string =>
  `fix(audit): address ${label} findings`;

/** Matches the subject of every fix commit an audit run makes, this run's or an earlier one's (`git log --extended-regexp`). */
export const AUDIT_COMMIT_PATTERN = String.raw`^fix\(audit\): address .+ findings$`;

// The commit runs the pre-commit hooks, which run their own gate steps.
const COMMIT_TIMEOUT_SECONDS = 1800;

const PROTECTED_PATH_TIMEOUT_SECONDS = 60;

// Prints `<status> <path>`, NUL-ended, for each path after `$3`. `$2` is the
// merge base's machinery, `$3` a tree whose own protected set also counts (or
// empty). The paths are arguments, not stdin, because a replay tape
// (`audit-floor/tape.ts`) knows a call by its arguments. That tree's data
// files are read by the merge base's library: a temporary data directory stands
// in for the library's own, so none of the tree's code runs.
const PROTECTED_PATHS_SCRIPT = `. "$1" || exit 2
globs=$(autonomy_protected_globs "$2") || exit 2
if [ -n "$3" ]; then
  data=$(mktemp -d "\${TMPDIR:-/tmp}/protected-path.XXXXXX") || exit 2
  trap 'rm -rf "$data"' EXIT
  mkdir "$data/.gaia" && ln -s "$2/.claude" "$data/.claude" || exit 2
  cp "$3/.gaia/autonomy-protected-paths.json" "$data/.gaia/" || exit 2
  _autonomy_data_directory="$data/.gaia"
  tree_globs=$(autonomy_protected_globs "$3") || exit 2
  globs="$globs"$'\\n'"$tree_globs"
fi
shift 3
for file in "$@"; do
  if autonomy_protected_match "$file" "$globs"; then
    printf 'protected %s\\0' "$file"
  else
    printf 'not-protected %s\\0' "$file"
  fi
done`;

type ProtectedPathStatus = 'not-protected' | 'protected' | 'unknown';

/**
 * Whether `.gaia/autonomy-protected-paths.json` protects each of `files`, by
 * the merge base's set and, given `alsoRoot`, by that tree's set too, read once
 * for all of them. A file is `unknown` when a protected set could not be read,
 * the read timed out, or it gave no answer for that file.
 */
export const protectedPathStatuses = (
  context: Pick<
    FlowContext,
    'auditFolder' | 'effects' | 'machineryRoot' | 'root'
  >,
  files: readonly string[],
  {alsoRoot = ''}: {alsoRoot?: string} = {}
): ReadonlyMap<string, ProtectedPathStatus> => {
  const statuses = new Map<string, ProtectedPathStatus>();
  const relativePaths = new Map<string, string>();

  for (const file of files) {
    const relative =
      file.startsWith(`${context.root}/`) ?
        file.slice(context.root.length + 1)
      : file.replace(/^\.\//, '');

    if (relative === '' || relative.startsWith('/')) {
      statuses.set(file, 'not-protected');
    } else {
      relativePaths.set(file, relative);
    }
  }

  if (relativePaths.size === 0) return statuses;

  const {exitCode, stdout} = context.effects.run(
    'bash',
    [
      '-c',
      PROTECTED_PATHS_SCRIPT,
      'confirm-protected-path',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      // The merge base's copy, so the audited branch cannot shorten the set
      // through its own `.gaia/packages.json`; `alsoRoot` only adds to it.
      context.machineryRoot,
      alsoRoot,
      ...relativePaths.values(),
    ],
    {timeoutSeconds: PROTECTED_PATH_TIMEOUT_SECONDS}
  );
  // A failed read may have answered for some paths before it stopped.
  const answers = new Set(exitCode === 0 ? splitZStream(stdout) : []);
  const unread: string[] = [];

  for (const [file, relative] of relativePaths) {
    if (answers.has(`protected ${relative}`)) {
      statuses.set(file, 'protected');
    } else if (answers.has(`not-protected ${relative}`)) {
      statuses.set(file, 'not-protected');
    } else {
      statuses.set(file, 'unknown');
      unread.push(relative);
    }
  }

  if (unread.length > 0) {
    logEvent(context, {exitCode, files: unread, kind: 'protected-set-unread'});
  }

  return statuses;
};

/** `protectedPathStatuses` for one file. */
export const protectedPathStatus = (
  context: FlowContext,
  file: string,
  options: {alsoRoot?: string} = {}
): ProtectedPathStatus =>
  protectedPathStatuses(context, [file], options).get(file) ?? 'unknown';

/**
 * Whether the protected set protects `file`. An unreadable set reads as not
 * protected, so a protected Major is not challenged; it still parks, and the
 * skip is logged.
 */
export const isProtectedPath = (
  context: FlowContext,
  file: string
): boolean => {
  const status = protectedPathStatus(context, file);

  if (status === 'unknown') {
    logEvent(context, {file, kind: 'protected-major-challenge-skipped'});
  }

  return status === 'protected';
};

/** The fixer's cannot_fix for one finding: unattended on a protected path, the protected handling; else a Minor recorded and a Critical or Major left open. A repair past its finding's scope budget is dropped, or abandons the fix, before this (`dropOverBudget`). */
export const applyCannotFix = (
  context: FlowContext,
  finding: Finding,
  entry: {protectedPath: string; reason: string}
): void => {
  if (
    context.isUnattendedAutonomy &&
    entry.protectedPath !== '' &&
    // Fail closed: a protected set that cannot be read is treated as protecting.
    protectedPathStatus(context, entry.protectedPath) !== 'not-protected'
  ) {
    finding.notes.push(
      `protected path: ${entry.protectedPath}: ${entry.reason.slice(0, 400)}`
    );
    // The flow parks on a protected Critical. A protected Major stays open
    // for the judge, or on the default route for a challenger when its own
    // file is protected; a Minor is recorded for a human.
    if (finding.severity !== 'Major') finding.outcome = 'protected';

    return;
  }

  finding.notes.push(`cannot_fix: ${entry.reason.slice(0, 400)}`);

  // A Critical or Major the fixer could not repair stays open for the judge.
  if (!isCriticalOrMajor(finding)) finding.outcome = 'recorded';
};

/**
 * Whether the fix commit at HEAD changed the line a finding cites; false when
 * it cites none or a diff cannot be read. The line counts in the commit the
 * finding was raised on, so an earlier fix's shift is applied first.
 */
const isCitedLineCommitted = (
  session: FixSession,
  {file, line, raisedAt}: Finding
): boolean => {
  if (line === undefined) return false;

  const earlier =
    raisedAt === undefined ?
      []
    : hunksBetween(session.context, {file, from: raisedAt, to: 'HEAD^'});
  const committed = hunksBetween(session.context, {
    file,
    from: 'HEAD^',
    to: 'HEAD',
  });

  if (earlier === undefined || committed === undefined) return false;

  const cited = shiftedLine(line, earlier);

  // A removed count of 0 is an insertion after `start`, which touches the
  // lines on both sides of it.
  return committed.some(
    ({removed, start}) =>
      cited >= start && cited <= start + (removed === 0 ? 1 : removed - 1)
  );
};

const applyEntry = async (
  session: FixSession,
  finding: Finding,
  {
    committedPaths,
    entry,
  }: {committedPaths: readonly string[]; entry: FixerEntry}
): Promise<void> => {
  // The last commit is this fix's own, or with none, the latest earlier one. A
  // repair by an earlier fix is not in this fix's commit, so it is passed over.
  const markFixed = (isByEarlierFix = false): void => {
    finding.outcome = 'fixed';
    finding.fixCommit = session.context.state.fixes.findLast(
      ({isCommitted, round}) =>
        isCommitted && !(isByEarlierFix && round === session.round)
    )?.after;
  };

  if (entry.disposition === 'fixed') {
    const claimed =
      entry.changedPaths.length > 0 ? entry.changedPaths : [finding.file];

    if (claimed.some((file) => committedPaths.includes(file))) {
      markFixed();
    } else if (
      claimed.some((file) => session.earlierPathsOf(finding).includes(file))
    ) {
      markFixed(true);
      finding.notes.push(
        `fix ${session.round}: repaired by an earlier fix of the same round`
      );
    } else {
      finding.notes.push(
        `fix ${session.round}: the fixer claimed a repair the committed tree does not show`
      );
    }
  } else if (
    entry.disposition === 'disputed' &&
    !isCriticalOrMajor(finding) &&
    isPolishReason(entry.reason)
  ) {
    // A Critical or Major never takes the polish label: it goes to the
    // dispute call, so the fixer's self-label cannot wave it past the judge.
    // A polish edit the fixer made anyway is fixed, so no residual row lists
    // it as left at the head. A committed file alone does not show it: the
    // commit may hold that file for another finding.
    if (
      entry.changedPaths.includes(finding.file) &&
      committedPaths.includes(finding.file) &&
      isCitedLineCommitted(session, finding)
    ) {
      markFixed();
    } else {
      finding.outcome = 'polish';
    }

    finding.notes.push(entry.reason.slice(0, 400));
  } else if (entry.disposition === 'disputed') {
    await settleDispute(session.context, finding, entry.reason);
  } else {
    applyCannotFix(session.context, finding, entry);
  }
};

/** Reads the fixer's dispositions back onto the findings. */
export const applyDispositions = async (
  session: FixSession,
  findings: readonly Finding[],
  committedPaths: readonly string[]
): Promise<void> => {
  for (const entry of readResult(session)?.entries ?? []) {
    const finding = findings.find(
      (candidate) => findingClass(candidate) === entry.findingClass
    );

    if (finding !== undefined) {
      // eslint-disable-next-line no-await-in-loop -- disputes are settled one at a time, each its own refuter call
      await applyEntry(session, finding, {committedPaths, entry});
    }
  }
};

/**
 * Stages the tracked changes and the new files declared by their own paths, commits through the hooks and
 * pushes (`pushFix`); returns the committed paths, none when nothing was
 * staged. `findings` are the fix's targets. Abandons the fix when HEAD
 * is not where the run left it (`refuseMovedHead`).
 */
export const commitAndPush = async (
  session: FixSession,
  findings: readonly Finding[],
  {label, record}: {label: string; record: FixRecord}
): Promise<string[]> => {
  refuseMovedHead(session.context);

  const paths = commitPaths(session);

  if (paths.length > 0) {
    const added = git(
      session.context,
      '--literal-pathspecs',
      'add',
      '-A',
      '--',
      ...paths
    );

    // A path that matches nothing makes git stage none of the list.
    if (added.exitCode !== 0) {
      throw new FixAbandoned(
        `git add refused: ${added.stderr.trim().slice(-300)}`,
        'git add refused'
      );
    }
  }

  const staged = lines(
    git(session.context, 'diff', '--cached', '--name-only').stdout
  );

  if (staged.length === 0) {
    record.outcome = 'nothing to commit';

    return [];
  }

  // Before the commit: a run stopped as it lands must leave the record.
  // The run waits for CI's suite, so a commit whose suite CI runs owes none.
  // A gate that ran the full suite on this very tree covers every fix left to CI.
  const isOwedAgain =
    isSuiteOwedAgain(session.context) && !didSuitePassOnIndex(session.context);
  const isOwed =
    isOwedAgain ||
    (session.context.suite !== undefined && !isSuiteLeftToCi(session.context));
  const owed =
    isOwed ? markSuiteOwed(session.context, {isOwedAgain}) : undefined;
  const removeCommitChecks = recordCommitChecks(session.context);
  const commit = await runBoundedAsync(
    session.context,
    COMMIT_TIMEOUT_SECONDS,
    [
      'git',
      '-C',
      session.context.root,
      'commit',
      '-q',
      '-m',
      // A redirect's label carries its finding's id, which a pushed commit
      // would keep public if the finding is marked security later.
      auditCommitSubject(
        label
          .replace(/^judge-redirect-.*/, 'judge redirect')
          .replaceAll('-', ' ')
      ),
    ]
  ).finally(removeCommitChecks);

  if (commit.exitCode !== 0) {
    const output = (commit.stdout + commit.stderr).trim().slice(-300);

    owed?.restore();

    throw new FixAbandoned(`commit refused: ${output}`, 'commit refused');
  }

  record.after = gitText(session.context, 'rev-parse', 'HEAD');
  record.isCommitted = true;
  record.outcome = 'committed';

  owed?.name(record);

  // A fix can change a kind of file whose rule was left out until now.
  writeInstructions(session.context.effects, {
    auditFolder: session.context.auditFolder,
    changedFiles: changedPaths(
      session.context,
      `${session.context.base}..HEAD`
    ),
    machineryRoot: session.context.machineryRoot,
  });

  try {
    await pushFix(session, findings, record);
  } finally {
    // The refused push took its commit back.
    if (record.after === record.before) owed?.restore();
  }

  return staged;
};
