/**
 * The end of a fix: the commit and push of the repair, then the fixer's
 * dispositions read back onto the findings it was given.
 */
import {homedir} from 'node:os';
import path from 'node:path';
import {settleDispute} from './challenge.js';
import {FixAbandoned} from './fix-abandoned.js';
import {excludeUntracked} from './fix-exclude.js';
import type {FixerEntry, FixSession} from './fix-session.js';
import {declaredPaths, readResult, trackedChanges} from './fix-session.js';
import {runBoundedAsync} from './gate.js';
import {AuditStop} from './model.js';
import {holdsSecurity} from './run-security.js';
import type {Finding, FixRecord, FlowContext} from './state.js';
import {isCriticalOrMajor, isPolishReason, logEvent} from './state.js';
import {git, gitText, lines} from './step-helpers.js';

const auditCommitSubject = (label: string): string =>
  `fix(audit): address ${label} findings`;

/** Matches the subject of every fix commit an audit run makes, this run's or an earlier one's (`git log --extended-regexp`). */
export const AUDIT_COMMIT_PATTERN = String.raw`^fix\(audit\): address .+ findings$`;

// The commit runs the pre-commit hooks, which run their own gate steps.
const COMMIT_TIMEOUT_SECONDS = 1800;
const PUSH_TIMEOUT_SECONDS = 600;

/** The dispositions entry key the fixer copies back for a finding. */
export const findingClass = (finding: Finding): string =>
  `defect/${finding.id}`;

const PROTECTED_PATH_TIMEOUT_SECONDS = 60;

// `$2` is the merge base's machinery, `$3` a tree whose own protected set also
// counts (or empty), `$4` the file. That tree's two data files are read by the
// merge base's library: a temporary data directory stands in for the library's
// own, so none of the tree's code runs.
const PROTECTED_PATH_SCRIPT = `. "$1" || exit 2
globs=$(autonomy_protected_globs "$2") || exit 2
autonomy_protected_match "$4" "$globs"
status=$?
[ "$status" -eq 1 ] && [ -n "$3" ] || exit "$status"
data=$(mktemp -d "\${TMPDIR:-/tmp}/protected-path.XXXXXX") || exit 2
trap 'rm -rf "$data"' EXIT
mkdir "$data/.gaia" && ln -s "$2/.claude" "$data/.claude" || exit 2
cp "$3/.gaia/autonomy-protected-paths.json" "$data/.gaia/" || exit 2
_autonomy_data_directory="$data/.gaia"
globs=$(autonomy_protected_globs "$3") || exit 2
autonomy_protected_match "$4" "$globs"`;

/**
 * Whether `.gaia/autonomy-protected-paths.json` protects `file`, by the merge
 * base's set and, given `alsoRoot`, by that tree's set too; `unknown` when a
 * protected set could not be read or the read timed out.
 */
export const protectedPathStatus = (
  context: FlowContext,
  file: string,
  {alsoRoot = ''}: {alsoRoot?: string} = {}
): 'not-protected' | 'protected' | 'unknown' => {
  const relative =
    file.startsWith(`${context.root}/`) ?
      file.slice(context.root.length + 1)
    : file.replace(/^\.\//, '');

  if (relative === '' || relative.startsWith('/')) return 'not-protected';

  // Exit 1 is "not protected"; exit 2 is a library or protected set that
  // could not be read, which must not pass for "not protected" without a trace.
  const {exitCode} = context.effects.run(
    'bash',
    [
      '-c',
      PROTECTED_PATH_SCRIPT,
      'confirm-protected-path',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      // The merge base's copy, so the audited branch cannot shorten the set
      // through its own `.gaia/packages.json`; `alsoRoot` only adds to it.
      context.machineryRoot,
      alsoRoot,
      relative,
    ],
    {timeoutSeconds: PROTECTED_PATH_TIMEOUT_SECONDS}
  );

  if (exitCode === 0) return 'protected';
  if (exitCode === 1) return 'not-protected';

  logEvent(context, {exitCode, file: relative, kind: 'protected-set-unread'});

  return 'unknown';
};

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

type Hunk = {added: number; removed: number; start: number};

const hunksBetween = (
  session: FixSession,
  {file, from, to}: {file: string; from: string; to: string}
): Hunk[] | undefined => {
  const diff = git(
    session.context,
    'diff',
    '-U0',
    '--no-color',
    '--no-ext-diff',
    from,
    to,
    '--',
    `:(literal)${file}`
  );

  if (diff.exitCode !== 0) return undefined;

  return [
    ...diff.stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm),
  ].map((hunk) => ({
    added: hunk[3] === undefined ? 1 : Number(hunk[3]),
    removed: hunk[2] === undefined ? 1 : Number(hunk[2]),
    start: Number(hunk[1]),
  }));
};

/** Where a line of the old side sits on the new side of `hunks`. */
const shiftedLine = (line: number, hunks: readonly Hunk[]): number =>
  hunks.reduce((shifted, {added, removed, start}) => {
    // An insertion (nothing removed) follows `start`.
    const lastTouched = removed === 0 ? start : start + removed - 1;

    return line > lastTouched ? shifted + added - removed : shifted;
  }, line);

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
    : hunksBetween(session, {file, from: raisedAt, to: 'HEAD^'});
  const committed = hunksBetween(session, {file, from: 'HEAD^', to: 'HEAD'});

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
  if (entry.disposition === 'fixed') {
    const claimed =
      entry.changedPaths.length > 0 ? entry.changedPaths : [finding.file];

    if (claimed.some((file) => committedPaths.includes(file))) {
      finding.outcome = 'fixed';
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
    finding.outcome =
      (
        entry.changedPaths.includes(finding.file) &&
        committedPaths.includes(finding.file) &&
        isCitedLineCommitted(session, finding)
      ) ?
        'fixed'
      : 'polish';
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

// The tree's root and the home folder written relative, so a published path
// names neither the machine nor its user.
const withLocalPathsHidden = (text: string, root: string): string => {
  const home = homedir();
  const relative = text.replaceAll(root, '.');

  return home.length > 1 ? relative.replaceAll(home, '~') : relative;
};

/**
 * Stages the declared and changed paths, commits through the hooks and
 * pushes; returns the committed paths, none when nothing was staged.
 */
export const commitAndPush = async (
  session: FixSession,
  label: string,
  record: FixRecord
): Promise<string[]> => {
  const paths = new Set([
    ...declaredPaths(session),
    ...trackedChanges(session.context),
  ]);

  if (paths.size > 0) {
    const added = git(session.context, 'add', '-A', '--', ...paths);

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
  );

  if (commit.exitCode !== 0) {
    const output = (commit.stdout + commit.stderr).trim().slice(-300);

    throw new FixAbandoned(`commit refused: ${output}`, 'commit refused');
  }

  record.after = gitText(session.context, 'rev-parse', 'HEAD');
  record.isCommitted = true;
  record.outcome = 'committed';

  excludeUntracked(session.context);

  const push = await runBoundedAsync(session.context, PUSH_TIMEOUT_SECONDS, [
    'git',
    '-C',
    session.context.root,
    'push',
    'origin',
    'HEAD',
  ]);

  if (push.exitCode !== 0) {
    logEvent(session.context, {
      kind: 'push-failed',
      stderr: push.stderr.trim().slice(-500),
      stdout: push.stdout.trim().slice(-2000),
    });

    // What refused the push, such as the pre-push knip check naming an export
    // the fix left unused, so the park says what to fix. Git's own lines about
    // the refused ref come last and say nothing about why, so they are dropped
    // before the tail is taken. The server's `remote:` lines stay out of the
    // park reason, which is published; the event above keeps the output's tail locally.
    // While the run holds a security finding or this fix wrote security tests,
    // the output stays local too: it can name the file and symbol of an unpushed fix.
    const isSecurityRun =
      holdsSecurity(session.context.state.findings) ||
      (session.hasSecurityWork ??
        (readResult(session)?.securityBehaviors ?? []).length > 0);
    const refusal = withLocalPathsHidden(
      (isSecurityRun ? [] : [push.stdout, push.stderr])
        .join('\n')
        .split('\n')
        .filter(
          (line) =>
            !/^(?:error: failed to push|To \S+$|hint: |remote:)/.test(line)
        )
        .join('\n'),
      session.context.root
    ).trim();
    // The tail starts at a whole line, unless one line alone is too long.
    const output =
      refusal.length > 600 ?
        refusal.slice(-600).replace(/^[^\n]*\n/, '')
      : refusal;

    throw new AuditStop(
      'parked',
      output === '' ?
        'could not push the fix commit'
      : `could not push the fix commit: ${output}`
    );
  }

  return staged;
};
