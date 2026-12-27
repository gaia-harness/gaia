/** Sends each thread what it is owed: a reply, then its resolving or reopening. */
import type {AuditSummary} from './comment.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {threadsDue} from './finding-threads-due.js';
import type {Due} from './finding-threads-due.js';
import {
  readOpenedThreads,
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

const reply = async (
  run: ThreadsRun,
  github: ThreadsGitHub,
  owed: readonly Owed[]
): Promise<void> => {
  const replies = owed.filter(isReplyOwed).flatMap(({text, threadId}) => {
    const body = markedText(run, github, {marker: PLAIN_MARKER, text});

    return body === undefined ? [] : [{body, threadId}];
  });
  const landed = await sendReplies(github, run.context.pullRequestId, replies);

  if (landed.size === 0) return;

  for (const {said, thread, threadId} of owed) {
    if (landed.has(threadId)) {
      thread.said = said;

      // The one reply that states the problem again.
      if (said === 'raised-again') thread.shownProblem = thread.problem;
    }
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
