/** What one audit run knows of the pull request's finding threads, and the steps that opening and answering them share. */
import {recordedAccepts} from './accept-settle.js';
import {scrubForGitHubChecked} from './comment.js';
import type {DiffLines} from './finding-threads-anchor.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {readPullRequestId} from './finding-threads-github.js';
import {matchThreads, writeThreads} from './finding-threads-store.js';
import type {FindingThread} from './finding-threads-store.js';
import {isCoveredBy, isFlagged, runSecuritySet} from './run-security.js';
import type {Finding, FlowContext, ModelCallRecord} from './state.js';

export type ThreadsContext = Pick<
  FlowContext,
  | 'auditFolder'
  | 'base'
  | 'machineryRoot'
  | 'mainRoot'
  | 'pr'
  | 'root'
  | 'state'
> & {
  /** The model calls made so far; the run adds to it. */
  calls: readonly ModelCallRecord[];
};

export type ThreadsRun = {
  context: ThreadsContext;
  /** The commit of each finding's fix, kept from the first look after it: a later fix has a commit of its own. */
  fixedIn: Map<Finding, string>;
  hasPosted: boolean;
  /** The thread of each finding that has one. */
  known: Map<Finding, FindingThread>;
  /** The lines of the pull request's diff at each commit read so far. */
  linesAt: Map<string, DiffLines | undefined>;
  pullRequest?: string;
  /** The findings of a review with no answer, which may still be on the pull request: none is posted twice. */
  refused: Set<Finding>;
  threads: FindingThread[];
};

export const saveThreads = (
  {context, threads}: ThreadsRun,
  {effects}: ThreadsGitHub
): void => {
  writeThreads({...context, effects}, threads);
};

export const pullRequestId = async (
  run: ThreadsRun,
  github: ThreadsGitHub
): Promise<string | undefined> => {
  run.pullRequest ??= await readPullRequestId(github);

  return run.pullRequest;
};

/**
 * Whether publishing would mark a finding security now. The findings keep the
 * mark they carry, which the audit settles them by.
 */
export const securityTest = ({
  state,
}: Pick<ThreadsContext, 'state'>): ((
  finding: Pick<
    Finding,
    'file' | 'isFlaggedSecurity' | 'isSecurity' | 'summary' | 'trackedFile'
  >
) => boolean) => {
  const set = runSecuritySet(state.findings, recordedAccepts(state));

  return (finding) => isFlagged(finding) || isCoveredBy(set, finding);
};

const noteFixes = ({context: {state}, fixedIn}: ThreadsRun): void => {
  const commit = state.fixes.findLast(({isCommitted}) => isCommitted)?.after;

  for (const finding of state.findings) {
    if (finding.outcome !== 'fixed') fixedIn.delete(finding);
    else if (commit !== undefined && !fixedIn.has(finding)) {
      fixedIn.set(finding, commit);
    }
  }
};

/**
 * Takes in what the audit did since the last look: matches the findings to the
 * threads again, and marks each thread whose finding is security by now, for good.
 */
export const refreshThreads = (
  run: ThreadsRun,
  github: ThreadsGitHub
): void => {
  const {context, known, threads} = run;
  const before = JSON.stringify(threads);
  const {findings} = context.state;
  const isSecurityNow = securityTest(context);
  const matched = matchThreads(
    {effects: github.effects, root: context.root},
    {findings, known, threads}
  );

  run.known = matched;

  for (const [finding, thread] of matched) {
    const {line, raisedAt} = finding;

    if (isSecurityNow(finding)) thread.isSecurity = true;

    if (line !== undefined && raisedAt !== undefined) {
      Object.assign(thread, {line, raisedAt});
    }
  }

  for (const thread of threads) {
    const {file, isSecurity, problem: summary} = thread;

    thread.isSecurity = isSecurityNow({file, isSecurity, summary});
  }

  noteFixes(run);

  // Now, since a mark may be all that changed, and no call then follows it.
  if (JSON.stringify(threads) !== before) saveThreads(run, github);
};

/**
 * `text` as GitHub gets it, behind its marker; undefined when it could not be
 * checked for machine-local references, and so may not be posted. The marker
 * goes in after the check, which could rewrite its key.
 */
export const markedText = (
  {context}: ThreadsRun,
  {effects}: ThreadsGitHub,
  {marker, text}: {marker: string; text: string}
): string | undefined => {
  const checked = scrubForGitHubChecked({...context, effects}, text);

  return checked.isWithheld ? undefined : `${marker}\n${checked.text}`;
};
