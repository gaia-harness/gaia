/**
 * The end of a fix: the commit and push of the repair, then the fixer's
 * dispositions read back onto the findings it was given.
 */
import path from 'node:path';
import {settleDispute} from './challenge.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {FixerEntry, FixSession} from './fix-session.js';
import {
  declaredPaths,
  readResult,
  trackedChanges,
  untrackedPaths,
} from './fix-session.js';
import {runBoundedAsync} from './gate.js';
import {AuditStop} from './model.js';
import type {Finding, FixRecord, FlowContext} from './state.js';
import {isCriticalOrMajor, logEvent} from './state.js';
import {git, gitText, lines} from './step-helpers.js';

// The commit runs the pre-commit hooks, which run their own gate steps.
const COMMIT_TIMEOUT_SECONDS = 1800;
const PUSH_TIMEOUT_SECONDS = 600;

const excludeFile = (context: FlowContext): string =>
  // `--git-path` maps `info/exclude` into the common dir, so a linked
  // worktree's exclude is the one git reads.
  gitText(
    context,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'info/exclude'
  );

const excludeStart = (context: FlowContext): string =>
  `# gaia audit exclusions start ${path.basename(context.auditFolder)}`;
const excludeEnd = (context: FlowContext): string =>
  `# gaia audit exclusions end ${path.basename(context.auditFolder)}`;

// Anchored, with the pattern characters escaped, so each line matches only the
// one path it names.
const excludePattern = (file: string): string => {
  const escaped = file.replaceAll(/[*?[\\\]]/g, String.raw`\$&`);

  return `/${escaped}`;
};

/**
 * Runtime output a test run leaves untracked (an upload folder) would make
 * every baseline refuse a dirty tree; it is excluded locally in the git
 * common dir's `info/exclude` for the length of the audit, never committed,
 * and `releaseExcluded` removes it, so a work-in-progress file present at the
 * start is not hidden from the clone afterwards.
 */
export const excludeUntracked = (context: FlowContext): void => {
  // A path the block fails to hide is one the tree reset's clean deletes.
  const untracked = untrackedPaths(context);

  if (untracked.length === 0) return;

  const exclude = excludeFile(context);
  const existing = context.effects.readFile(exclude) ?? '';

  context.effects.mkdir(path.dirname(exclude));
  context.effects.appendFile(
    exclude,
    [
      // A last line with no newline would swallow the start marker.
      ...(existing === '' || existing.endsWith('\n') ? [] : ['']),
      excludeStart(context),
      ...untracked.map((file) => excludePattern(file)),
      excludeEnd(context),
      '',
    ].join('\n')
  );
  logEvent(context, {count: untracked.length, kind: 'excluded-untracked'});
};

/** Removes every exclusion block this audit's `excludeUntracked` appended. */
export const releaseExcluded = (context: FlowContext): void => {
  const exclude = excludeFile(context);
  const text = context.effects.readFile(exclude);

  if (text === undefined) return;

  const kept: string[] = [];
  let isInsideBlock = false;

  for (const line of text.split('\n')) {
    if (line === excludeStart(context)) isInsideBlock = true;
    else if (line === excludeEnd(context)) isInsideBlock = false;
    else if (!isInsideBlock) kept.push(line);
  }

  context.effects.writeFile(exclude, kept.join('\n'));
};

/** The dispositions entry key the fixer copies back for a finding. */
export const findingClass = (finding: Finding): string =>
  `defect/${finding.id}`;

const PROTECTED_PATH_TIMEOUT_SECONDS = 60;

/**
 * Whether `.gaia/autonomy-protected-paths.json` protects `file`; `unknown`
 * when the protected set could not be read or the read timed out.
 */
export const protectedPathStatus = (
  context: FlowContext,
  file: string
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
      '. "$1" || exit 2; globs=$(autonomy_protected_globs "$2") || exit 2; autonomy_protected_match "$3" "$globs"',
      'confirm-protected-path',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      // The merge base's copy, so the audited branch cannot place package
      // globs through its own `.gaia/packages.json`.
      context.machineryRoot,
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

/** The fixer's cannot_fix for one finding: unattended on a protected path, the protected handling; else a Minor recorded and a Critical or Major left open. */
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
    /^polish\b/i.test(entry.reason)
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
      `fix(audit): address ${label.replaceAll('-', ' ')} findings`,
    ]
  );

  if (commit.exitCode !== 0) {
    const output = (commit.stdout + commit.stderr).trim().slice(-300);

    throw new FixAbandoned(`commit refused: ${output}`, 'commit refused');
  }

  record.after = gitText(session.context, 'rev-parse', 'HEAD');
  record.isCommitted = true;
  record.outcome = 'committed';
  session.context.state.isFixUnreviewed = true;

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
    throw new AuditStop(
      'parked',
      `could not push the fix commit: ${push.stderr.trim().slice(-200)}`
    );
  }

  return staged;
};
