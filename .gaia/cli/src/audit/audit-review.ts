import {z} from 'zod';
/**
 * The one GitHub review of an audit run, and the only place that writes it. It
 * is posted with the first findings and its body replaced by the summary at the
 * end, or posted at the end with the summary, and it collapses what earlier runs
 * posted. Each call waits for its answer, so that no interrupt lands between a
 * post and the id it gives.
 */
import {randomUUID} from 'node:crypto';
import {
  SUMMARY_MARKER,
  TRUSTED_AUTHOR_ASSOCIATIONS,
} from '../residue/leftovers.js';
import {callApi, callGraphql, readNodes} from './finding-threads-api.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {isOwnDraftCleared, isPendingRefusal} from './finding-threads-github.js';
import {RUN_MARKER, runMarker} from './finding-threads-text.js';

export type AuditReview = {
  /** Earlier runs' reviews were looked at; asked once a run. */
  hasCollapsed: boolean;
  /** A post was sent and gave no id, so GitHub may hold it. */
  isUnanswered: boolean;
  /** Names the run in the hidden marker of the body posted before the end. */
  key: string;
  /** What GitHub holds of the run: its review, or the issue comment that stands in for it. */
  posted?: {id: number; isComment: boolean; node: string};
};

export const newAuditReview = (): AuditReview => ({
  hasCollapsed: false,
  isUnanswered: false,
  key: randomUUID().replaceAll('-', ''),
});

export type LineComment = {body: string; line: number; path: string};

export type ReviewPost = {
  body: string;
  comments: readonly LineComment[];
  /** The commit the comments' lines count in. */
  commit: string;
};

/** The pull request as the review's calls name it. */
export type ReviewTarget = {
  github: ThreadsGitHub;
  /** The pull request's GraphQL id. */
  pullRequest: string;
  review: AuditReview;
};

type Answer = ReturnType<typeof callApi>;

const postedSchema = z.object({id: z.number().int(), node_id: z.string()});

// Takes up what a post put on the pull request; the reason when it gave none.
const taken = (
  review: AuditReview,
  {json, reason}: Answer,
  isComment: boolean
): string | undefined => {
  const parsed = postedSchema.safeParse(json);

  if (reason !== undefined || !parsed.success) return reason ?? 'no id';

  review.posted = {
    id: parsed.data.id,
    isComment,
    node: parsed.data.node_id,
  };

  return undefined;
};

/** Posts a review: GitHub takes it with all its line comments or refuses it whole. */
const sendReview = (
  {github, pullRequest}: ReviewTarget,
  {body, comments, commit}: ReviewPost
): Answer => {
  const send = (): Answer =>
    callApi(
      github,
      ['--method', 'POST', `repos/{owner}/{repo}/pulls/${github.pr}/reviews`],
      {
        body,
        event: 'COMMENT',
        ...(comments.length > 0 && {
          comments: comments.map((comment) => ({...comment, side: 'RIGHT'})),
          commit_id: commit,
        }),
      }
    );
  const first = send();

  return isPendingRefusal(first) && isOwnDraftCleared(github, pullRequest) ?
      send()
    : first;
};

/** Posts the review before the end of the run. False, and logged, when GitHub gave no id; it may hold it all the same. */
export const postEarlyReview = (
  target: ReviewTarget,
  post: ReviewPost
): boolean => {
  const {github, review} = target;
  const failure = taken(review, sendReview(target, post), false);

  if (failure === undefined) return true;

  review.isUnanswered = true;
  github.onFailure('post a review', failure);

  return false;
};

const postedBodySchema = z.object({
  authorAssociation: z.string(),
  body: z.string(),
  fullDatabaseId: z.union([z.string(), z.number()]).nullable(),
  id: z.string(),
  isMinimized: z.boolean(),
  viewerDidAuthor: z.boolean(),
});

type PostedBody = z.infer<typeof postedBodySchema>;

const readBodies = (
  {github, pullRequest}: ReviewTarget,
  connection: 'comments' | 'reviews'
): PostedBody[] | undefined =>
  readNodes(github, pullRequest, {
    call: `read the ${connection}`,
    connection,
    fields:
      'id fullDatabaseId isMinimized viewerDidAuthor authorAssociation body',
    node: postedBodySchema,
  });

/** Looks for the run's own review after a post that gave no id. Throws when GitHub cannot say, since a guess could post a second one. */
export const findReview = (target: ReviewTarget): void => {
  const {review} = target;

  if (!review.isUnanswered) return;

  const reviews = readBodies(target, 'reviews');

  if (reviews === undefined) {
    throw new Error('looking for the audit review failed');
  }

  // Anyone can write a body that opens with the marker, so only this account's
  // counts.
  const own = reviews.find(
    ({body, viewerDidAuthor}) =>
      viewerDidAuthor && body.startsWith(runMarker(review.key))
  );

  review.isUnanswered = false;

  if (own !== undefined) {
    review.posted = {
      id: Number(own.fullDatabaseId),
      isComment: false,
      node: own.id,
    };
  }
};

/** Replaces the body the run posted; the reason when GitHub refused. */
export const editReview = (
  {github, review: {posted}}: ReviewTarget,
  body: string
): string | undefined => {
  if (posted === undefined) return 'nothing is posted';

  return callApi(
    github,
    posted.isComment ?
      ['--method', 'PATCH', `repos/{owner}/{repo}/issues/comments/${posted.id}`]
    : [
        '--method',
        'PUT',
        `repos/{owner}/{repo}/pulls/${github.pr}/reviews/${posted.id}`,
      ],
    {body}
  ).reason;
};

/**
 * Posts the summary of a run with nothing on the pull request yet. Returns
 * whether its line comments went with it: a post refused with them goes out
 * without them, and one refused for the person's own pending review goes out as
 * an ordinary comment. Throws when neither landed.
 */
export const postSummaryReview = (
  target: ReviewTarget,
  post: ReviewPost
): boolean => {
  const {github, review} = target;
  let hasComments = post.comments.length > 0;
  let answer = sendReview(target, post);

  if (
    hasComments &&
    !isPendingRefusal(answer) &&
    answer.reason?.includes('HTTP 422') === true
  ) {
    github.onFailure('post the line comments', answer.reason);
    hasComments = false;
    answer = sendReview(target, {...post, comments: []});
  }

  const isComment = isPendingRefusal(answer);

  if (isComment) {
    hasComments = false;
    answer = callApi(
      github,
      ['--method', 'POST', `repos/{owner}/{repo}/issues/${github.pr}/comments`],
      {body: post.body}
    );
  }

  const failure = taken(review, answer, isComment);

  if (failure !== undefined) {
    throw new Error(`posting the audit summary failed: ${failure}`);
  }

  return hasComments;
};

/**
 * Collapses as outdated, once a run, the reviews and summary comments of
 * earlier runs that still show, whether this account or another trusted author
 * ran them. A reply's review has a marker of its own and stays.
 */
export const collapseEarlier = (target: ReviewTarget): void => {
  const {github, review} = target;

  if (review.hasCollapsed) return;

  review.hasCollapsed = true;

  const earlier = (['reviews', 'comments'] as const)
    .flatMap((connection) => readBodies(target, connection) ?? [])
    .filter(
      ({authorAssociation, body, id, isMinimized, viewerDidAuthor}) =>
        !isMinimized &&
        id !== review.posted?.node &&
        (viewerDidAuthor ||
          TRUSTED_AUTHOR_ASSOCIATIONS.has(authorAssociation)) &&
        (body.startsWith(SUMMARY_MARKER) || body.startsWith(RUN_MARKER))
    );

  for (const {id} of earlier) {
    const {reason} = callGraphql(
      github,
      'mutation($id:ID!){minimizeComment(input:{subjectId:$id,classifier:OUTDATED}){minimizedComment{isMinimized}}}',
      {id}
    );

    if (reason !== undefined) {
      github.onFailure('collapse an earlier review', reason);
    }
  }
};
