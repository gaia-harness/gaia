/** The answers the GitHub in memory gives, in the shapes `gh api` prints. */
import type {ProcessResult} from '../../util/run-process.js';
import {fail, ok} from './fake-effects.js';

export type FakeBody = {
  /** Absent: `OWNER`, or `NONE` on somebody else's. */
  authorAssociation?: string;
  body: string;
  id: number;
  isMinimized?: boolean;
  /** Somebody else wrote it. */
  isOthers?: boolean;
};

const UNPROCESSABLE = 'gh: Unprocessable Entity (HTTP 422)';

export const ONE_PENDING =
  'User can only have one pending review per pull request';

export const refusal = (message: string): ProcessResult => ({
  ...fail(UNPROCESSABLE),
  stdout: JSON.stringify({errors: [message]}),
});

export const fields = (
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
export const listed = (
  connection: string,
  bodies: readonly FakeBody[]
): ProcessResult =>
  fields({
    node: {
      [connection]: {
        nodes: bodies.map((posted) => {
          const {authorAssociation, body, id, isMinimized, isOthers} = posted;

          return {
            authorAssociation:
              authorAssociation ?? (isOthers === true ? 'NONE' : 'OWNER'),
            body,
            fullDatabaseId: `${id}`,
            id: `${id}`,
            isMinimized: isMinimized === true,
            viewerDidAuthor: isOthers !== true,
          };
        }),
        pageInfo: {endCursor: null, hasNextPage: false},
      },
    },
  });

export type Variables = Record<string, string>;

// Each aliased field of a document, answered by `one`.
export const eachField = (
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
