/** The push of a fix's commit, and what a refused one leaves behind. */
import {homedir} from 'node:os';
import type {ProcessResult} from '../util/run-process.js';
import {runBoundedAsync} from './bounded-run.js';
import {TIMED_OUT_EXIT} from './effects.js';
import {FixAbandoned} from './fix-abandoned.js';
import {excludeUntracked} from './fix-exclude.js';
import {saveDroppedFix} from './fix-patch.js';
import type {FixSession} from './fix-session.js';
import {readResult} from './fix-session.js';
import {unfinishedPark} from './model.js';
import {holdsSecurity} from './run-security.js';
import type {Finding, FixRecord, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {GH_TIMEOUT_SECONDS, git, lines} from './step-helpers.js';

const PUSH_TIMEOUT_SECONDS = 600;

// The tree's root and the home folder written relative, so a published path
// names neither the machine nor its user.
const withLocalPathsHidden = (text: string, root: string): string => {
  const home = homedir();
  const relative = text.replaceAll(root, '.');

  return home.length > 1 ? relative.replaceAll(home, '~') : relative;
};

// Whether git says outright that a hook or the remote refused the push. A
// dropped connection prints a `fatal:` line, and the server may still apply
// such a push after the remote is read.
const isRefused = ({exitCode, stderr}: ProcessResult): boolean =>
  exitCode !== TIMED_OUT_EXIT &&
  /^error: failed to push some refs/m.test(stderr) &&
  !/^fatal: /m.test(stderr);

// Whether the branch on the remote the push went to sits at `commit`; false
// when that cannot be read, or when the push went to several remotes.
const isRemoteAt = async (
  context: FlowContext,
  commit: string
): Promise<boolean> => {
  const url = git(context, 'remote', 'get-url', '--push', '--all', 'origin');
  const branch = git(context, 'branch', '--show-current');
  const ref = `refs/heads/${branch.stdout.trim()}`;
  const listed = await runBoundedAsync(context, GH_TIMEOUT_SECONDS, [
    'git',
    '-C',
    context.root,
    'ls-remote',
    url.stdout.trim(),
    ref,
  ]);

  // `ls-remote` also lists a longer ref that ends in this one.
  return (
    listed.exitCode === 0 && lines(listed.stdout).includes(`${commit}\t${ref}`)
  );
};

/**
 * Takes back the fix's own commit when it provably never reached the remote:
 * the remote branch still sits where the fix started, and HEAD is that one
 * commit on top of it. Returns whether the branch is back there.
 */
const undoUnpushedCommit = async (
  session: FixSession,
  findings: readonly Finding[],
  record: FixRecord
): Promise<boolean> => {
  const {context} = session;
  const commitAt = (revision: string): string =>
    git(context, 'rev-parse', revision).stdout.trim();

  if (
    !(await isRemoteAt(context, record.before)) ||
    commitAt('HEAD') !== record.after ||
    commitAt('HEAD^') !== record.before
  ) {
    return false;
  }

  saveDroppedFix(session, findings, {
    range: {after: record.after, before: record.before},
  });
  git(context, 'reset', '-q', '--hard', record.before);

  if (commitAt('HEAD') !== record.before) return false;

  record.after = record.before;
  record.isCommitted = false;

  return true;
};

/**
 * Pushes the commit a fix of `findings` just made. A failed push parks, except
 * a refused one of a fix of authored Minors alone outside the full loop: its
 * commit is undone and the fix abandoned, when the commit provably never
 * reached the remote.
 */
export const pushFix = async (
  session: FixSession,
  findings: readonly Finding[],
  record: FixRecord
): Promise<void> => {
  const includeUntracked = excludeUntracked(session.context);
  const push = await runBoundedAsync(session.context, PUSH_TIMEOUT_SECONDS, [
    'git',
    '-C',
    session.context.root,
    'push',
    'origin',
    'HEAD',
  ]);

  if (push.exitCode === 0) return;

  logEvent(session.context, {
    kind: 'push-failed',
    stderr: push.stderr.trim().slice(-500),
    stdout: push.stdout.trim().slice(-2000),
  });

  if (
    isRefused(push) &&
    session.isMinorsOnly &&
    (await undoUnpushedCommit(session, findings, record))
  ) {
    // So the reset that follows deletes what the fixer created undeclared.
    includeUntracked();

    throw new FixAbandoned(
      'push refused, and the fix commit undone: the push-failed event holds the output',
      'push refused'
    );
  }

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

  throw unfinishedPark(
    output === '' ?
      'could not push the fix commit'
    : `could not push the fix commit: ${output}`
  );
};
