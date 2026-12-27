/**
 * What a finding's review thread is owed, from the run's own findings and
 * accepts and the local thread file alone.
 */
import {settlingAccepts} from './accept-settle.js';
import {matchingAccept} from './accept.js';
import type {Acceptance} from './accept.js';
import {publicCarried} from './comment-withheld.js';
import type {AuditSummary} from './comment.js';
import type {ThreadsRun} from './finding-threads-run.js';
import type {FindingThread} from './finding-threads-store.js';
import {
  acceptedText,
  declinedText,
  fixedText,
  GONE_TEXT,
  leftText,
  raisedAgainText,
} from './finding-threads-text.js';
import {asPriorFinding} from './parked-minors.js';
import {comparableFile, statedProblem} from './run-security.js';
import type {Finding} from './state.js';

/** What a thread is to say, and whether it is then resolved. */
export type Due = {
  isResolved: boolean;
  /** The problem the thread states once `text` is on it. */
  problem: string;
  said: FindingThread['said'];
  /** Posted only when the thread last said something else. */
  text: () => string;
  thread: FindingThread;
};

type Owed = Omit<Due, 'problem' | 'thread'> & {problem?: string};

const isAbout = (
  thread: FindingThread,
  {file, summary}: Pick<Finding, 'file' | 'summary'>
): boolean =>
  comparableFile(file) === thread.file &&
  statedProblem(summary) === thread.problem;

const acceptedAs = ({reason}: Acceptance): Owed => ({
  isResolved: true,
  said: 'accepted',
  text: () => acceptedText({reason}),
});

const leftAs = (
  finding: Finding,
  {leftovers}: Pick<AuditSummary, 'leftovers'>
): Owed => ({
  isResolved: true,
  said: 'left',
  text: () => leftText(finding, leftovers),
});

/** What the thread says as it stands, for one owed nothing but its resolving. */
const unchanged = ({said}: FindingThread, isResolved: boolean): Owed => ({
  isResolved,
  said,
  text: () => '',
});

const isStanding = ({said}: FindingThread): boolean =>
  said === 'found' || said === 'raised-again';

// Whether this run's reviews read the code of `thread`, or were handed its
// finding to check again.
const isReviewed = (
  {hasPrReviewRun, reviewedHead, tier}: AuditSummary,
  thread: FindingThread
): boolean => {
  if (tier === undefined || tier.tier === 'full') {
    return reviewedHead !== undefined || hasPrReviewRun === true;
  }

  // With no earlier PR review to start from, this run's read the whole of it.
  if (hasPrReviewRun === true && tier.prReviewedHead === undefined) return true;

  return (
    tier.tier === 'delta' &&
    (tier.paths.includes(thread.file) ||
      tier.priorFindings.some((prior) => isAbout(thread, prior)))
  );
};

/** What the thread of a finding this run holds is owed. */
const owedForFinding = (
  finding: Finding,
  thread: FindingThread,
  {
    accepts,
    fixedIn,
    published,
  }: {
    accepts: readonly Acceptance[];
    fixedIn: string | undefined;
    published: AuditSummary | undefined;
  }
): Owed | undefined => {
  if (finding.outcome === 'fixed') {
    return fixedIn === undefined ? undefined : (
        {isResolved: true, said: 'fixed', text: () => fixedText(fixedIn)}
      );
  }

  const accept = matchingAccept(accepts, finding);

  if (accept !== undefined) return acceptedAs(accept);

  if (finding.outcome === 'refuted' || finding.outcome === 'disputed') {
    return {
      isResolved: true,
      said: finding.outcome,
      text: () => declinedText(finding),
    };
  }

  if (published !== undefined) return leftAs(finding, published);
  if (isStanding(thread)) return unchanged(thread, false);

  return {
    isResolved: false,
    problem: statedProblem(finding.summary),
    said: 'raised-again',
    text: () =>
      raisedAgainText(
        finding,
        statedProblem(finding.summary) !== thread.problem
      ),
  };
};

/** What the thread of a finding an earlier run raised, and this one does not hold, is owed. */
const owedForEarlier = (
  thread: FindingThread,
  accepts: readonly Acceptance[],
  published: AuditSummary | undefined
): Owed | undefined => {
  if (thread.isResolved) return undefined;

  const accept = accepts.find(({finding}) => isAbout(thread, finding));

  if (accept !== undefined) return acceptedAs(accept);
  if (!isStanding(thread)) return unchanged(thread, true);
  if (published === undefined) return undefined;

  const carried = publicCarried(published).find((prior) =>
    isAbout(thread, prior)
  );

  if (carried !== undefined) return leftAs(asPriorFinding(carried), published);

  return isReviewed(published, thread) ?
      {isResolved: true, said: 'gone', text: () => GONE_TEXT}
    : undefined;
};

/**
 * What each thread is owed now. `published` is the clean verdict's summary,
 * once there is one: only then is a finding left in the code answered, a thread
 * of an earlier run settled, and a security finding's resolved without a word.
 */
export const threadsDue = (
  {
    context,
    fixedIn,
    known,
    threads,
  }: Pick<ThreadsRun, 'context' | 'fixedIn' | 'known' | 'threads'>,
  published?: AuditSummary
): Due[] => {
  const accepts = settlingAccepts(context.state);
  const findingOf = new Map(
    [...known].map(([finding, thread]) => [thread, finding])
  );

  return threads.flatMap((thread) => {
    const finding = findingOf.get(thread);
    let owed: Owed | undefined;

    if (thread.isSecurity) {
      owed = published === undefined ? undefined : unchanged(thread, true);
    } else if (finding === undefined) {
      owed = owedForEarlier(thread, accepts, published);
    } else {
      owed = owedForFinding(finding, thread, {
        accepts,
        fixedIn: fixedIn.get(finding),
        published,
      });
    }

    return (
        owed === undefined ||
          (owed.said === thread.said && owed.isResolved === thread.isResolved)
      ) ?
        []
      : [{problem: thread.problem, ...owed, thread}];
  });
};
