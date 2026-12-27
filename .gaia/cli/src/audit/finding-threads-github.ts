/**
 * The GitHub calls behind the finding threads. Each returns what landed and
 * never throws on a refusal, since no thread is worth a verdict. GitHub allows
 * one pending review for each person on a pull request, and refuses a new
 * review or reply beside it: a person's own is never touched, and one an
 * interrupted run left is deleted.
 */
import {z} from 'zod';
import {callApi, callGraphql} from './finding-threads-api.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {
  markerKey,
  PLAIN_MARKER,
  THREAD_MARKER,
} from './finding-threads-text.js';

// Past this many pages of a hundred threads the read gives up, so a cursor that
// never ends cannot hold the audit.
const THREAD_PAGES_LIMIT = 50;

const pendingSchema = z.object({
  node: z.object({
    reviews: z.object({
      nodes: z.array(z.object({body: z.string(), id: z.string()})),
    }),
  }),
});

export const deleteReview = async (
  github: ThreadsGitHub,
  review: string
): Promise<boolean> => {
  const {data, reason} = await callGraphql(
    github,
    'mutation($review:ID!){deletePullRequestReview(input:{pullRequestReviewId:$review}){pullRequestReview{id}}}',
    {review}
  );

  if (reason !== undefined) github.onFailure('delete a pending review', reason);

  return data.deletePullRequestReview != null;
};

// Whether a pending review an interrupted run left was there and is gone. GitHub
// shows a pending review to its author alone.
const isOwnDraftCleared = async (
  github: ThreadsGitHub,
  pullRequest: string
): Promise<boolean> => {
  const {data} = await callGraphql(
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

// `attempt`, once more when a pending review of the audit's own refused it.
const pastOwnDraft = async <Result extends {reason?: string}>(
  github: ThreadsGitHub,
  pullRequest: string,
  attempt: () => Promise<Result>
): Promise<Result> => {
  const first = await attempt();

  return (
      first.reason?.includes('one pending review') === true &&
        (await isOwnDraftCleared(github, pullRequest))
    ) ?
      attempt()
    : first;
};

export type ThreadComment = {body: string; line: number; path: string};

/**
 * Opens one thread for each of `comments` as one review, on the lines of
 * `commit`. GitHub takes all of them or none. Returns the review's REST id,
 * undefined when the call failed, though one that timed out may still have
 * posted them.
 */
export const postReview = async (
  github: ThreadsGitHub,
  pullRequest: string,
  {
    body,
    comments,
    commit,
  }: {body: string; comments: readonly ThreadComment[]; commit: string}
): Promise<number | undefined> => {
  const {json, reason} = await pastOwnDraft(github, pullRequest, async () =>
    callApi(
      github,
      ['--method', 'POST', `repos/{owner}/{repo}/pulls/${github.pr}/reviews`],
      {
        body,
        comments: comments.map((comment) => ({...comment, side: 'RIGHT'})),
        commit_id: commit,
        event: 'COMMENT',
      }
    )
  );
  const parsed = z.object({id: z.number().int()}).safeParse(json);

  if (reason === undefined && parsed.success) return parsed.data.id;

  github.onFailure('post a review', reason ?? 'no review id');

  return undefined;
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

const threadsPageSchema = z.object({
  node: z.object({
    reviewThreads: z.object({
      nodes: z.array(
        z.object({
          comments: z.object({
            nodes: z.array(
              z.object({
                body: z.string(),
                fullDatabaseId: restIdSchema,
                pullRequestReview: z
                  .object({fullDatabaseId: restIdSchema})
                  .nullable(),
              })
            ),
          }),
          id: z.string(),
        })
      ),
      pageInfo: z.object({
        endCursor: z.string().nullable(),
        hasNextPage: z.boolean(),
      }),
    }),
  }),
});

/**
 * The threads on the pull request that open with a key. Anyone can copy one into
 * a later comment, so each key's oldest counts. Undefined when a page cannot be
 * read.
 */
export const readOpenedThreads = async (
  github: ThreadsGitHub,
  pullRequest: string
): Promise<OpenedThread[] | undefined> => {
  const opened = new Map<string, OpenedThread>();
  let after: null | string = null;

  for (let page = 0; page < THREAD_PAGES_LIMIT; page += 1) {
    // eslint-disable-next-line no-await-in-loop -- each page names the next
    const {data, reason} = await callGraphql(
      github,
      'query($id:ID!,$after:String){node(id:$id){... on PullRequest{reviewThreads(first:100,after:$after){pageInfo{endCursor hasNextPage} nodes{id comments(first:1){nodes{fullDatabaseId body pullRequestReview{fullDatabaseId}}}}}}}}',
      {after, id: pullRequest}
    );
    const parsed = threadsPageSchema.safeParse(data);

    if (!parsed.success) {
      github.onFailure('read the threads', reason ?? 'unexpected answer');

      return undefined;
    }

    const {nodes, pageInfo} = parsed.data.node.reviewThreads;

    for (const {comments, id} of nodes) {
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

    if (!pageInfo.hasNextPage || pageInfo.endCursor === null) break;

    after = pageInfo.endCursor;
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
  const {data, reason} = await callGraphql(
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
  /** Called when GitHub cannot say whether it took the review holding this reply. */
  onUnconfirmed?: (review: string) => void;
  threadId: string;
};

const startedSchema = z.object({
  addPullRequestReview: z.object({
    pullRequestReview: z.object({id: z.string()}),
  }),
});

// The thread ids of the items whose own field, `item<index>`, came back: one
// refused item leaves the others to land.
const landedOf = <Item extends {threadId: string}>(
  items: readonly Item[],
  data: Record<string, unknown>
): Set<string> =>
  new Set(
    items
      .filter((_item, index) => data[`item${index}`] != null)
      .map(({threadId}) => threadId)
  );

// Adds each reply to the pending `review`, as the field `item<index>`.
const addReplies = async (
  github: ThreadsGitHub,
  review: string,
  replies: readonly ThreadReply[]
): ReturnType<typeof callGraphql> => {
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

  return callGraphql(
    github,
    `mutation($review:ID!,${declared.join(',')}){${answers.join(' ')}}`,
    variables
  );
};

// What became of the review once submitted; `unsent` leaves it to be deleted.
const submitReview = async (
  github: ThreadsGitHub,
  review: string
): Promise<'sent' | 'unknown' | 'unsent'> => {
  const {data, reason} = await callGraphql(
    github,
    'mutation($review:ID!){submitPullRequestReview(input:{pullRequestReviewId:$review,event:COMMENT}){pullRequestReview{id}}}',
    {review}
  );

  if (data.submitPullRequestReview != null) return 'sent';

  github.onFailure('submit the replies', reason ?? 'no answer');

  const state = await reviewState(github, review);

  return state === 'sent' || state === 'unknown' ? state : 'unsent';
};

/**
 * Sends `replies` as one review, so they notify once, and returns the threads
 * whose reply is on the pull request. When GitHub cannot say whether it took
 * the review, none are returned and each reply in it is told.
 */
export const sendReplies = async (
  github: ThreadsGitHub,
  pullRequest: string,
  replies: readonly ThreadReply[]
): Promise<ReadonlySet<string>> => {
  if (replies.length === 0) return new Set();

  const started = await pastOwnDraft(github, pullRequest, async () =>
    callGraphql(
      github,
      'mutation($id:ID!,$body:String!){addPullRequestReview(input:{pullRequestId:$id,body:$body}){pullRequestReview{id}}}',
      {body: PLAIN_MARKER, id: pullRequest}
    )
  );
  const parsed = startedSchema.safeParse(started.data);

  if (!parsed.success) {
    github.onFailure('start the replies', started.reason ?? 'no review id');
    // A call that timed out may still have made the review. Only one carrying
    // the audit's own marker is deleted.
    await isOwnDraftCleared(github, pullRequest);

    return new Set();
  }

  const review = parsed.data.addPullRequestReview.pullRequestReview.id;
  const answered = await addReplies(github, review, replies);
  const landed = landedOf(replies, answered.data);

  if (answered.reason !== undefined) {
    github.onFailure('reply', answered.reason);
  }

  if (landed.size > 0) {
    const state = await submitReview(github, review);

    if (state === 'sent') return landed;

    if (state === 'unknown') {
      for (const {onUnconfirmed, threadId} of replies) {
        if (landed.has(threadId)) onUnconfirmed?.(review);
      }

      return new Set();
    }
  }

  // Left pending, it would refuse every later post, and a person's own review.
  await deleteReview(github, review);

  return new Set();
};

/** Resolves or reopens each thread, and returns the ones GitHub changed. */
export const setResolved = async (
  github: ThreadsGitHub,
  changes: readonly {isResolved: boolean; threadId: string}[]
): Promise<ReadonlySet<string>> => {
  if (changes.length === 0) return new Set();

  const declared = changes.map((_change, index) => `$thread${index}:ID!`);
  const fields = changes.map(
    ({isResolved}, index) =>
      `item${index}:${isResolved ? 'resolveReviewThread' : 'unresolveReviewThread'}(input:{threadId:$thread${index}}){thread{id}}`
  );
  const {data, reason} = await callGraphql(
    github,
    `mutation(${declared.join(',')}){${fields.join(' ')}}`,
    Object.fromEntries(
      changes.map(({threadId}, index) => [`thread${index}`, threadId])
    )
  );

  if (reason !== undefined) github.onFailure('resolve or reopen', reason);

  return landedOf(changes, data);
};
