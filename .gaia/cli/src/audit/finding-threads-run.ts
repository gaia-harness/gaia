/** What one audit run knows of the pull request's finding threads, and the steps that opening and answering them share. */
import {recordedAccepts} from './accept-settle.js';
import {scrubForGitHubChecked} from './comment.js';
import type {DiffLines} from './finding-threads-anchor.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {matchThreads, writeThreads} from './finding-threads-store.js';
import type {FindingThread} from './finding-threads-store.js';
import {
  isCoveredBy,
  isFlagged,
  runSecuritySet,
  statedProblem,
} from './run-security.js';
import type {Finding, FlowContext, ModelCallRecord} from './state.js';

/** A finding whose line comment is still to be posted, on its line at the commit the run started from. */
export type Opening = {
  file: string;
  finding: Finding;
  line: number;
  thread: FindingThread;
};

export type ThreadsContext = Pick<
  FlowContext,
  | 'auditFolder'
  | 'base'
  | 'machineryRoot'
  | 'mainRoot'
  | 'pr'
  | 'preAuditHead'
  | 'root'
  | 'state'
> & {
  /** The model calls made so far; the run adds to it. */
  calls: readonly ModelCallRecord[];
  /** The pull request's GraphQL id. */
  pullRequestId: string;
};

export type ThreadsRun = {
  context: ThreadsContext;
  /** The keys of the posts found not to be on the pull request, so a save does not bring them back. */
  dropped: Set<string>;
  /** The thread of each finding that has one. */
  known: Map<Finding, FindingThread>;
  /** The lines of the pull request's diff at the commit the run started from, once read. */
  lines?: DiffLines;
  /** Emptied once the review holding them is on the pull request. */
  opening: Opening[];
  threads: FindingThread[];
};

export const saveThreads = (
  {context, dropped, threads}: ThreadsRun,
  {effects}: ThreadsGitHub
): void => {
  writeThreads({...context, effects}, threads, dropped);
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
    const {line, raisedAt, summary} = finding;

    if (isSecurityNow(finding)) thread.isSecurity = true;

    thread.problem = statedProblem(summary);

    if (line !== undefined && raisedAt !== undefined) {
      Object.assign(thread, {line, raisedAt});
    }
  }

  for (const thread of threads) {
    const {
      earlierProblems = [],
      file,
      isSecurity,
      problem,
      shownProblem,
    } = thread;

    thread.isSecurity = [problem, shownProblem, ...earlierProblems].some(
      (summary) => isSecurityNow({file, isSecurity, summary, trackedFile: file})
    );
  }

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
