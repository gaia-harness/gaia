/** Sends each thread what it is owed: a reply, then its resolving or reopening. */
import type {AuditSummary} from './comment.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {threadsDue} from './finding-threads-due.js';
import type {Due} from './finding-threads-due.js';
import {
  deleteReview,
  readOpenedThreads,
  reviewState,
  sendReplies,
  setResolved,
} from './finding-threads-github.js';
import {
  markedText,
  refreshThreads,
  saveThreads,
} from './finding-threads-run.js';
import type {ThreadsRun} from './finding-threads-run.js';
import {PLAIN_MARKER} from './finding-threads-text.js';

type Owed = Due & {threadId: string};

/**
 * Gives each thread the ids that replies and resolving take, which the post's
 * answer does not hold. False when GitHub's threads cannot be read.
 */
export const lookUpIds = async (
  run: ThreadsRun,
  github: ThreadsGitHub
): Promise<boolean> => {
  const missing = run.threads.filter(({threadId}) => threadId === undefined);

  if (missing.length === 0) return true;

  const opened = await readOpenedThreads(github, run.context.pullRequestId);

  if (opened === undefined) return false;

  for (const {key, ...ids} of opened) {
    const thread = missing.find((entry) => entry.key === key);

    if (thread !== undefined) Object.assign(thread, ids);
  }

  saveThreads(run, github);

  return true;
};

const isReplyOwed = ({said, thread}: Due): boolean => said !== thread.said;

const markSaid = (thread: Due['thread'], said: Due['said']): void => {
  thread.said = said;

  // The one reply that states the problem again.
  if (said === 'raised-again' && thread.problem !== thread.shownProblem) {
    thread.earlierProblems = [
      ...(thread.earlierProblems ?? []),
      thread.shownProblem,
    ];
    thread.shownProblem = thread.problem;
  }
};

// Takes what `review` holds off hold: said when GitHub took it, else owed again.
const release = (
  {threads}: ThreadsRun,
  review: string,
  isSent: boolean
): void => {
  for (const thread of threads) {
    const {unconfirmed} = thread;

    if (unconfirmed?.review === review) {
      if (isSent) markSaid(thread, unconfirmed.said);

      delete thread.unconfirmed;
    }
  }
};

// Settles each reply an earlier look could not: on the pull request, or to be
// sent again. It stays held while GitHub cannot say, or does not delete a
// review that is still pending.
const confirmReplies = async (
  run: ThreadsRun,
  github: ThreadsGitHub
): Promise<void> => {
  const reviews = new Set(
    run.threads.flatMap(({unconfirmed}) => unconfirmed?.review ?? [])
  );

  for (const review of reviews) {
    // eslint-disable-next-line no-await-in-loop -- one call at a time on the pull request
    const state = await reviewState(github, review);
    const isSettled =
      state === 'sent' ||
      state === 'gone' ||
      // eslint-disable-next-line no-await-in-loop -- as above
      (state === 'pending' && (await deleteReview(github, review)));

    if (isSettled) {
      release(run, review, state === 'sent');
      saveThreads(run, github);
    }
  }
};

const reply = async (
  run: ThreadsRun,
  github: ThreadsGitHub,
  owed: readonly Owed[]
): Promise<void> => {
  const held: string[] = [];
  const replies = owed
    .filter(isReplyOwed)
    .flatMap(({said, text, thread, threadId}) => {
      const body = markedText(run, github, {marker: PLAIN_MARKER, text});

      const onUnconfirmed = (review: string): void => {
        thread.unconfirmed = {review, said};
        held.push(threadId);
      };

      return body === undefined ? [] : [{body, onUnconfirmed, threadId}];
    });
  const landed = await sendReplies(github, run.context.pullRequestId, replies);

  if (landed.size === 0 && held.length === 0) return;

  for (const {said, thread, threadId} of owed) {
    if (landed.has(threadId)) markSaid(thread, said);
  }

  saveThreads(run, github);
};

// A thread whose reply did not land keeps its state, so the two never disagree.
const resolve = async (
  run: ThreadsRun,
  github: ThreadsGitHub,
  owed: readonly Owed[]
): Promise<void> => {
  const changes = owed.filter(
    (entry) =>
      !isReplyOwed(entry) && entry.isResolved !== entry.thread.isResolved
  );
  const changed = await setResolved(github, changes);

  if (changed.size === 0) return;

  for (const {isResolved, thread, threadId} of changes) {
    if (changed.has(threadId)) thread.isResolved = isResolved;
  }

  saveThreads(run, github);
};

/** `published`: the clean verdict's summary, once there is one; see `threadsDue`. */
export const answerThreads = async (
  run: ThreadsRun,
  github: ThreadsGitHub,
  published?: AuditSummary
): Promise<void> => {
  const takeDue = (): Due[] => {
    refreshThreads(run, github);

    return threadsDue(run, published);
  };

  await confirmReplies(run, github);

  if (takeDue().length === 0) return;

  await lookUpIds(run, github);

  // Asked again after the wait, since a finding may be security by now.
  const owed = takeDue().flatMap((due) => {
    const {threadId} = due.thread;

    return threadId === undefined ? [] : [{...due, threadId}];
  });

  await reply(run, github, owed);
  await resolve(run, github, owed);
};
