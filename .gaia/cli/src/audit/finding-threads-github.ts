/**
 * The GitHub calls behind the finding threads. Each returns what landed and
 * never throws on a refusal, since no thread is worth a verdict. GitHub allows
 * one pending review for each person on a pull request, and refuses a new
 * review or reply beside it: a person's own is never touched, and one the audit
 * left is deleted.
 */
import {z} from 'zod';
import {
  callGraphql,
  callGraphqlAsync,
  readNodes,
} from './finding-threads-api.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {landedOf} from './finding-threads-resolve.js';
import type {FindingThread} from './finding-threads-store.js';
import {
  markerKey,
  PLAIN_MARKER,
  repliesBody,
  THREAD_MARKER,
} from './finding-threads-text.js';

export {setResolved} from './finding-threads-resolve.js';

const pendingSchema = z.object({
  node: z.object({
    reviews: z.object({
      nodes: z.array(z.object({body: z.string(), id: z.string()})),
    }),
  }),
});

export const deleteReview = (
  github: ThreadsGitHub,
  review: string
): boolean => {
  const {data, reason} = callGraphql(
    github,
    'mutation($review:ID!){deletePullRequestReview(input:{pullRequestReviewId:$review}){pullRequestReview{id}}}',
    {review}
  );

  if (reason !== undefined) github.onFailure('delete a pending review', reason);

  return data.deletePullRequestReview != null;
};

/** Whether GitHub refused a call because the person has a pending review. */
export const isPendingRefusal = ({reason}: {reason?: string}): boolean =>
  reason?.includes('one pending review') === true;

/**
 * Whether a pending review of the audit's own, left by an interrupted run, a
 * start whose answer was lost or a delete that failed, was there and is gone.
 * GitHub shows a pending review to its author alone.
 */
export const isOwnDraftCleared = (
  github: ThreadsGitHub,
  pullRequest: string
): boolean => {
  const {data} = callGraphql(
    github,
    'query($id:ID!){node(id:$id){... on PullRequest{reviews(states:PENDING,first:10){nodes{id body}}}}}',
    {id: pullRequest}
  );
  const parsed = pendingSchema.safeParse(data);
  const draft =
    parsed.success ?
      parsed.data.node.reviews.nodes.find(({body}) =>
        body.startsWith(THREAD_MARKER)
      )
    : undefined;

  return draft !== undefined && deleteReview(github, draft.id);
};

/** A thread the audit opened, by the key its opening comment hides. */
export type OpenedThread = {
  commentId: number;
  key: string;
  reviewId: number;
  threadId: string;
};

// GraphQL gives a 64-bit id as a string, and a null one only leaves its own
// thread unread.
const restIdSchema = z.union([z.string(), z.number()]).nullable();

const threadSchema = z.object({
  comments: z.object({
    nodes: z.array(
      z.object({
        body: z.string(),
        fullDatabaseId: restIdSchema,
        pullRequestReview: z.object({fullDatabaseId: restIdSchema}).nullable(),
      })
    ),
  }),
  id: z.string(),
});

/**
 * The threads on the pull request that open with a key. Anyone can copy one into
 * a later comment, so each key's oldest counts. Undefined when a page cannot be
 * read.
 */
export const readOpenedThreads = (
  github: ThreadsGitHub,
  pullRequest: string
): OpenedThread[] | undefined => {
  const threads = readNodes(github, pullRequest, {
    call: 'read the threads',
    connection: 'reviewThreads',
    fields:
      'id comments(first:1){nodes{fullDatabaseId body pullRequestReview{fullDatabaseId}}}',
    node: threadSchema,
  });

  if (threads === undefined) return undefined;

  const opened = new Map<string, OpenedThread>();

  for (const {comments, id} of threads) {
    const [first] = comments.nodes;
    const key = markerKey(first?.body ?? '');
    const comment = first?.fullDatabaseId ?? undefined;
    const review = first?.pullRequestReview?.fullDatabaseId ?? undefined;

    if (
      comment !== undefined &&
      key !== undefined &&
      review !== undefined &&
      Number(comment) < (opened.get(key)?.commentId ?? Infinity)
    ) {
      opened.set(key, {
        commentId: Number(comment),
        key,
        reviewId: Number(review),
        threadId: id,
      });
    }
  }

  return [...opened.values()];
};

/**
 * What became of a review GitHub gave no answer about: `gone` when it was
 * deleted, `unknown` when GitHub cannot say now.
 */
export const reviewState = async (
  github: ThreadsGitHub,
  review: string
): Promise<'gone' | 'pending' | 'sent' | 'unknown'> => {
  const {data, reason} = await callGraphqlAsync(
    github,
    'query($review:ID!){node(id:$review){... on PullRequestReview{state}}}',
    {review}
  );
  const parsed = z
    .object({node: z.object({state: z.string()}).nullable()})
    .safeParse(data);

  if (!parsed.success) return 'unknown';

  const {node} = parsed.data;

  if (node === null) {
    return reason === undefined || reason.includes('Could not resolve') ?
        'gone'
      : 'unknown';
  }

  return node.state === 'PENDING' ? 'pending' : 'sent';
};

export type ThreadReply = {
  body: string;
  /** Called when GitHub cannot say whether it took the review holding this reply, and does not delete it either. */
  onUnconfirmed?: (review: string) => void;
  /** What the reply says, which the review's visible line counts. */
  said: FindingThread['said'];
  threadId: string;
};

const startedSchema = z.object({
  addPullRequestReview: z.object({
    pullRequestReview: z.object({id: z.string()}),
  }),
});

// Adds each reply to the pending `review`, as the field `item<index>`.
const addReplies = async (
  github: ThreadsGitHub,
  review: string,
  replies: readonly ThreadReply[]
): ReturnType<typeof callGraphqlAsync> => {
  const declared = replies.map(
    (_reply, index) => `$thread${index}:ID!,$body${index}:String!`
  );
  const answers = replies.map(
    (_reply, index) =>
      `item${index}:addPullRequestReviewThreadReply(input:{pullRequestReviewId:$review,pullRequestReviewThreadId:$thread${index},body:$body${index}}){comment{id}}`
  );
  const variables: Record<string, string> = {review};

  for (const [index, {body, threadId}] of replies.entries()) {
    variables[`thread${index}`] = threadId;
    variables[`body${index}`] = body;
  }

  return callGraphqlAsync(
    github,
    `mutation($review:ID!,${declared.join(',')}){${answers.join(' ')}}`,
    variables
  );
};

// What became of the review once submitted; `unsent` leaves it to be deleted.
const submitReview = async (
  github: ThreadsGitHub,
  review: string,
  body: string
): Promise<'sent' | 'unknown' | 'unsent'> => {
  const {data, reason} = await callGraphqlAsync(
    github,
    'mutation($review:ID!,$body:String!){submitPullRequestReview(input:{pullRequestReviewId:$review,event:COMMENT,body:$body}){pullRequestReview{id}}}',
    {body, review}
  );

  if (data.submitPullRequestReview != null) return 'sent';

  github.onFailure('submit the replies', reason ?? 'no answer');

  const state = await reviewState(github, review);

  return state === 'sent' || state === 'unknown' ? state : 'unsent';
};

// GitHub deletes only a review it did not take, so a delete that fails tells
// each reply that it may be on the pull request.
const deleteOrTell = (
  github: ThreadsGitHub,
  review: string,
  replies: readonly ThreadReply[]
): void => {
  if (deleteReview(github, review)) return;

  for (const {onUnconfirmed} of replies) onUnconfirmed?.(review);
};

/**
 * Sends `replies` as one review, so they notify once, and returns the threads
 * whose reply is on the pull request. When GitHub cannot say whether it took
 * the review and does not delete it either, none are returned and each reply in
 * it is told.
 */
export const sendReplies = async (
  github: ThreadsGitHub,
  pullRequest: string,
  replies: readonly ThreadReply[]
): Promise<ReadonlySet<string>> => {
  if (replies.length === 0) return new Set();

  const start = async (): ReturnType<typeof callGraphqlAsync> =>
    callGraphqlAsync(
      github,
      'mutation($id:ID!,$body:String!){addPullRequestReview(input:{pullRequestId:$id,body:$body}){pullRequestReview{id}}}',
      {body: PLAIN_MARKER, id: pullRequest}
    );
  let started = await start();

  if (isPendingRefusal(started) && isOwnDraftCleared(github, pullRequest)) {
    started = await start();
  }

  const parsed = startedSchema.safeParse(started.data);

  if (!parsed.success) {
    github.onFailure('start the replies', started.reason ?? 'no review id');
    // A call that timed out may still have made the review. Only one carrying
    // the audit's own marker is deleted.
    isOwnDraftCleared(github, pullRequest);

    return new Set();
  }

  const review = parsed.data.addPullRequestReview.pullRequestReview.id;
  const answered = await addReplies(github, review, replies);
  const landed = landedOf(replies, answered.data);

  if (answered.reason !== undefined) {
    github.onFailure('reply', answered.reason);
  }

  if (landed.size > 0) {
    const state = await submitReview(
      github,
      review,
      repliesBody(
        replies
          .filter(({threadId}) => landed.has(threadId))
          .map(({said}) => said)
      )
    );

    if (state === 'sent') return landed;

    if (state === 'unknown') {
      deleteOrTell(
        github,
        review,
        replies.filter(({threadId}) => landed.has(threadId))
      );

      return new Set();
    }
  }

  // Left pending, it would refuse every later post, and a person's own review.
  deleteReview(github, review);

  return new Set();
};
