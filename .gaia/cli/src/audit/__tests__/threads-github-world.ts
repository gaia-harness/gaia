/**
 * A pull request's reviews, threads and comments in memory, answering the `gh`
 * calls of the audit's review as GitHub does: a review with one bad line is
 * refused whole, a person has one pending review at most, and a mutation of
 * several fields gives null for the refused one and exits 1.
 */
import type {ProcessResult} from '../../util/run-process.js';
import type {RunCall} from './fake-effects.js';
import {argvOf, fail, ok} from './fake-effects.js';

export type FakeGitHub = {
  /** Answers a `gh api` call of the threads; undefined for any other command. */
  answer: (call: RunCall) => ProcessResult | undefined;
  /** Each call answered, by its name, in order. */
  calls: string[];
  /** The pull request's ordinary comments. */
  comments: FakeBody[];
  /** Lines the diff lacks, as `path:line`. */
  outside: Set<string>;
  refused: Set<RefusedCall>;
  reviews: FakeReview[];
  threads: FakeThread[];
};

/** The calls a test can make GitHub refuse; `bodies` is the list of reviews. `answer`, `start-answer` and `submit-answer` take a post, a start or a submit and lose its answer. */
export type RefusedCall =
  | 'answer'
  | 'bodies'
  | 'collapse'
  | 'delete'
  | 'edit'
  | 'post'
  | 'read'
  | 'reply'
  | 'resolve'
  | 'start'
  | 'start-answer'
  | 'state'
  | 'submit'
  | 'submit-answer';

type FakeBody = {
  body: string;
  id: number;
  isMinimized?: boolean;
  /** Somebody else wrote it. */
  isOthers?: boolean;
};

type FakeReview = FakeBody & {isPending: boolean};

type FakeThread = {
  /** The opening comment, then each reply. */
  comments: {body: string; review: number}[];
  commit: string;
  id: string;
  isResolved: boolean;
  line: number;
  path: string;
};

const UNPROCESSABLE = 'gh: Unprocessable Entity (HTTP 422)';
const ONE_PENDING = 'User can only have one pending review per pull request';

const refusal = (message: string): ProcessResult => ({
  ...fail(UNPROCESSABLE),
  stdout: JSON.stringify({errors: [message]}),
});

const fields = (
  data: Record<string, unknown>,
  message = 'refused'
): ProcessResult => {
  const isRefused = Object.values(data).includes(null);

  return {
    ...(isRefused ? fail(`gh: ${message}`) : ok()),
    stdout: JSON.stringify({data, ...(isRefused && {errors: [{message}]})}),
  };
};

// One page that holds every body.
const listed = (
  connection: string,
  bodies: readonly FakeBody[]
): ProcessResult =>
  fields({
    node: {
      [connection]: {
        nodes: bodies.map(({body, id, isMinimized, isOthers}) => ({
          body,
          fullDatabaseId: `${id}`,
          id: `${id}`,
          isMinimized: isMinimized === true,
          viewerDidAuthor: isOthers !== true,
        })),
        pageInfo: {endCursor: null, hasNextPage: false},
      },
    },
  });

type Variables = Record<string, string>;

// Each aliased field of a document, answered by `one`.
const eachField = (
  query: string,
  one: (index: string) => object | undefined
): ProcessResult =>
  fields(
    Object.fromEntries(
      [...query.matchAll(/item(\d+):/g)].map(([, index = '']) => [
        `item${index}`,
        one(index) ?? null,
      ])
    )
  );

export const fakeGitHub = (): FakeGitHub => {
  const world: Omit<FakeGitHub, 'answer'> = {
    calls: [],
    comments: [],
    outside: new Set(),
    refused: new Set(),
    reviews: [],
    threads: [],
  };
  let nextId = 100;

  const takeId = (): number => {
    nextId += 1;

    return nextId;
  };

  const drafts = new Map<number, {body: string; threadId: string}[]>();
  const pending = (): FakeReview | undefined =>
    world.reviews.find(({isPending}) => isPending);
  const threadOf = (id: string | undefined): FakeThread | undefined =>
    world.threads.find((thread) => thread.id === id);

  const post = (input: string): ProcessResult => {
    if (world.refused.has('post')) return fail('gh: HTTP 502');
    if (pending() !== undefined) return refusal(ONE_PENDING);

    const {
      body,
      comments = [],
      commit_id: commit = '',
    } = JSON.parse(input) as {
      body: string;
      comments?: {body: string; line: number; path: string}[];
      commit_id?: string;
    };

    if (comments.some(({line, path}) => world.outside.has(`${path}:${line}`))) {
      return refusal('Line could not be resolved');
    }

    const id = takeId();

    world.reviews.push({body, id, isPending: false});
    world.threads.push(
      ...comments.map((comment) => ({
        comments: [{body: comment.body, review: id}],
        commit,
        id: `T${takeId()}`,
        isResolved: false,
        line: comment.line,
        path: comment.path,
      }))
    );

    return world.refused.has('answer') ?
        fail('timed out')
      : ok(JSON.stringify({id, node_id: `${id}`}));
  };

  // Replaces the body of a review or a comment.
  const edit = (
    bodies: readonly FakeBody[],
    id: number,
    input: string
  ): ProcessResult => {
    const edited = bodies.find((entry) => entry.id === id);

    if (world.refused.has('edit') || edited === undefined) {
      return fail('gh: HTTP 502');
    }

    edited.body = (JSON.parse(input) as {body: string}).body;

    return ok(JSON.stringify({id}));
  };

  const start = ({body}: Variables): ProcessResult => {
    if (world.refused.has('start')) return fail('gh: HTTP 502');

    if (pending() !== undefined) {
      return fields({addPullRequestReview: null}, ONE_PENDING);
    }

    const id = takeId();

    world.reviews.push({body: body ?? '', id, isPending: true});
    drafts.set(id, []);

    if (world.refused.has('start-answer')) return fail('timed out');

    return fields({addPullRequestReview: {pullRequestReview: {id: `${id}`}}});
  };

  const submit = ({review = ''}: Variables): ProcessResult => {
    if (world.refused.has('submit')) return fail('gh: HTTP 502');

    const id = Number(review);

    for (const {body, threadId} of drafts.get(id) ?? []) {
      threadOf(threadId)?.comments.push({body, review: id});
    }

    drafts.delete(id);
    world.reviews = world.reviews.map((entry) =>
      entry.id === id ? {...entry, isPending: false} : entry
    );

    return world.refused.has('submit-answer') ?
        fail('timed out')
      : fields({submitPullRequestReview: {pullRequestReview: {id: review}}});
  };

  const graphql = (input: string): ProcessResult => {
    const {query, variables} = JSON.parse(input) as {
      query: string;
      variables: Variables;
    };
    const named = (
      [
        ['deletePullRequestReview', 'delete'],
        ['submitPullRequestReview', 'submit'],
        ['addPullRequestReviewThreadReply', 'reply'],
        ['addPullRequestReview', 'start'],
        ['esolveReviewThread', 'resolve'],
        ['reviewThreads', 'read'],
        ['minimizeComment', 'collapse'],
        ['reviews(first:100', 'bodies'],
        ['comments(first:100', 'comments'],
        ['on PullRequestReview{state}', 'state'],
        ['reviews(states:PENDING', 'drafts'],
      ] as const
    ).find(([text]) => query.includes(text))?.[1];

    world.calls.push(named ?? 'unknown');

    switch (named) {
      case 'bodies': {
        return world.refused.has('bodies') ?
            fail('gh: HTTP 502')
          : listed('reviews', world.reviews);
      }

      case 'collapse': {
        const collapsed = [...world.reviews, ...world.comments].find(
          ({id}) => id === Number(variables.id)
        );

        if (world.refused.has('collapse') || collapsed === undefined) {
          return fields({minimizeComment: null});
        }

        collapsed.isMinimized = true;

        return fields({minimizeComment: {}});
      }

      case 'comments': {
        return listed('comments', world.comments);
      }

      case 'delete': {
        const id = Number(variables.review);
        const isSubmitted = world.reviews.some(
          (review) => review.id === id && !review.isPending
        );

        if (world.refused.has('delete') || isSubmitted) {
          return fields({deletePullRequestReview: null});
        }

        world.reviews = world.reviews.filter((review) => review.id !== id);

        return fields({deletePullRequestReview: {}});
      }

      case 'drafts': {
        return fields({
          node: {
            reviews: {
              nodes: world.reviews
                .filter(({isPending}) => isPending)
                .map(({body, id}) => ({body, id: `${id}`})),
            },
          },
        });
      }

      case 'read': {
        return world.refused.has('read') ?
            fail('gh: HTTP 502')
          : fields({
              node: {
                reviewThreads: {
                  nodes: world.threads.map(({comments, id}) => ({
                    comments: {
                      nodes: comments.slice(0, 1).map(({body, review}) => ({
                        body,
                        fullDatabaseId: `${Number(id.slice(1)) + 1000}`,
                        pullRequestReview: {fullDatabaseId: `${review}`},
                      })),
                    },
                    id,
                  })),
                  pageInfo: {endCursor: null, hasNextPage: false},
                },
              },
            });
      }

      case 'reply': {
        return eachField(query, (index) => {
          const threadId = variables[`thread${index}`] ?? '';

          if (world.refused.has('reply') || threadOf(threadId) === undefined) {
            return undefined;
          }

          drafts
            .get(Number(variables.review))
            ?.push({body: variables[`body${index}`] ?? '', threadId});

          return {comment: {}};
        });
      }

      case 'resolve': {
        return eachField(query, (index) => {
          const thread = threadOf(variables[`thread${index}`]);

          if (world.refused.has('resolve') || thread === undefined) {
            return undefined;
          }

          thread.isResolved = !query.includes(`item${index}:un`);

          return {thread: {}};
        });
      }

      case 'start': {
        return start(variables);
      }

      case 'state': {
        const review = world.reviews.find(
          ({id}) => id === Number(variables.review)
        );

        return world.refused.has('state') ?
            fail('gh: HTTP 502')
          : fields({
              node: {
                state: review?.isPending === true ? 'PENDING' : 'COMMENTED',
              },
            });
      }

      case 'submit': {
        return submit(variables);
      }

      case undefined: {
        return fail(`unknown document: ${query}`);
      }
    }
  };

  const answer = (call: RunCall): ProcessResult | undefined => {
    const [program, api, ...args] = argvOf(call);
    const input = call.options?.input ?? '';

    if (program !== 'gh' || api !== 'api') return undefined;
    if (args[0] === 'graphql') return graphql(input);

    if (args.some((argument) => /\/pulls\/\d+\/reviews$/.test(argument))) {
      world.calls.push('post');

      return post(input);
    }

    const target = args.find((argument) => argument.startsWith('repos/{'));

    if (target?.endsWith('/comments') === true) {
      const id = takeId();

      world.calls.push('comment');
      world.comments.push({
        body: (JSON.parse(input) as {body: string}).body,
        id,
      });

      return ok(JSON.stringify({id, node_id: `${id}`}));
    }

    if (args.includes('PUT') || args.includes('PATCH')) {
      world.calls.push('edit');

      return edit(
        args.includes('PUT') ? world.reviews : world.comments,
        Number(target?.split('/').at(-1)),
        input
      );
    }

    return undefined;
  };

  return Object.assign(world, {answer});
};
