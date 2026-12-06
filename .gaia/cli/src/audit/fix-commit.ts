/**
 * The end of a fix: the commit and push of the repair, then the fixer's
 * dispositions read back onto the findings it was given.
 */
import path from 'node:path';
import {settleDispute} from './challenge.js';
import type {FixerEntry, FixSession} from './fix-session.js';
import {
  declaredPaths,
  excludeUntracked,
  FixAbandoned,
  readResult,
  trackedChanges,
} from './fix-session.js';
import {runBounded} from './gate.js';
import {AuditStop} from './model.js';
import type {Finding, FixRecord, FlowContext} from './state.js';
import {isCriticalOrMajor} from './state.js';
import {git, gitText, lines} from './step-helpers.js';

// The commit runs the pre-commit hooks, which run their own gate steps.
const COMMIT_TIMEOUT_SECONDS = 1800;
const PUSH_TIMEOUT_SECONDS = 600;

/** The dispositions entry key the fixer copies back for a finding. */
export const findingClass = (finding: Finding): string =>
  `defect/${finding.id}`;

const isProtectedPath = (context: FlowContext, file: string): boolean => {
  const relative =
    file.startsWith(`${context.root}/`) ?
      file.slice(context.root.length + 1)
    : file.replace(/^\.\//, '');

  if (relative === '' || relative.startsWith('/')) return false;

  return (
    context.effects.run('bash', [
      '-c',
      '. "$1" && globs=$(autonomy_protected_globs "$2") && autonomy_protected_match "$3" "$globs"',
      'confirm-protected-path',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      context.root,
      relative,
    ]).exitCode === 0
  );
};

const applyCannotFix = (
  context: FlowContext,
  finding: Finding,
  entry: {protectedPath: string; reason: string}
): void => {
  if (
    context.isUnattendedAutonomy &&
    entry.protectedPath !== '' &&
    isProtectedPath(context, entry.protectedPath)
  ) {
    finding.notes.push(
      `protected path: ${entry.protectedPath}: ${entry.reason.slice(0, 400)}`
    );
    // A Critical whose only repair is protected stays open so the run parks
    // on it; a Minor or Major is recorded for a human and never parks.
    if (finding.severity !== 'Critical') finding.outcome = 'protected';

    return;
  }

  finding.notes.push(`cannot_fix: ${entry.reason.slice(0, 400)}`);
  // A Critical or Major the fixer could not repair stays open for the judge.
  if (!isCriticalOrMajor(finding)) finding.outcome = 'recorded';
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
    /^polish\b/i.test(entry.reason)
  ) {
    finding.outcome = 'polish';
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
export const commitAndPush = (
  session: FixSession,
  label: string,
  record: FixRecord
): string[] => {
  const paths = new Set([
    ...declaredPaths(session),
    ...trackedChanges(session.context),
  ]);

  if (paths.size > 0) git(session.context, 'add', '-A', '--', ...paths);

  const staged = lines(
    git(session.context, 'diff', '--cached', '--name-only').stdout
  );

  if (staged.length === 0) {
    record.outcome = 'nothing to commit';

    return [];
  }

  const commit = runBounded(session.context, COMMIT_TIMEOUT_SECONDS, [
    'git',
    '-C',
    session.context.root,
    'commit',
    '-q',
    '-m',
    `fix(audit): address ${label.replaceAll('-', ' ')} findings`,
  ]);

  if (commit.exitCode !== 0) {
    const output = (commit.stdout + commit.stderr).trim().slice(-300);

    throw new FixAbandoned(`commit refused: ${output}`);
  }

  record.after = gitText(session.context, 'rev-parse', 'HEAD');
  record.isCommitted = true;
  record.outcome = 'committed';

  excludeUntracked(session.context);

  const push = runBounded(session.context, PUSH_TIMEOUT_SECONDS, [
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
