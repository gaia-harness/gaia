/**
 * Every earlier body of the audit driver's summary comments, read from
 * GitHub's edit history. `gaia audit run` edits one summary comment in place
 * on each run, so its current body holds only the last run's findings; each
 * earlier run's body survives as a revision of that comment.
 */
import {runGh} from '../util/run-process.js';

// Every revision is a whole body, of up to 65,536 characters. This many
// comments at `REVISIONS_PER_COMMENT` each stays under the runner's output
// buffer, past which the call fails and the whole tally with it.
const IDS_PER_QUERY = 8;

// A hung call would otherwise stall the background refresher for good.
const HISTORY_TIMEOUT_SECONDS = 60;

// Honest limit: a comment edited more than this many times keeps only its
// newest revisions here, and a revision its author deleted from the history
// has no body. Both lose earlier runs' findings, which undercounts, the
// direction the tally already fails in when a read falls short.
const REVISIONS_PER_COMMENT = 100;

const HISTORY_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on IssueComment {
      id
      userContentEdits(first: ${REVISIONS_PER_COMMENT}) { nodes { editedAt diff } }
    }
  }
}`;

export type CommentRevision = {body: string; editedAt: string};

// `diff` is, despite its name, the whole body as that revision left it.
const revisionsOf = (node: unknown): [string, CommentRevision[]] | null => {
  if (typeof node !== 'object' || node === null) return null;
  const {id, userContentEdits} = node as Record<string, unknown>;
  const edits = (userContentEdits as null | undefined | {nodes?: unknown})
    ?.nodes;

  if (typeof id !== 'string' || !Array.isArray(edits)) return null;

  const revisions: CommentRevision[] = [];

  for (const edit of edits) {
    const {diff, editedAt} = (edit ?? {}) as Record<string, unknown>;

    if (typeof diff === 'string') {
      revisions.push({
        body: diff,
        editedAt: typeof editedAt === 'string' ? editedAt : '',
      });
    }
  }

  return [id, revisions];
};

const readBatch = (
  cwd: string,
  ids: readonly string[],
  revisions: Map<string, CommentRevision[]>
): boolean => {
  const result = runGh(
    [
      'api',
      'graphql',
      '-f',
      `query=${HISTORY_QUERY}`,
      ...ids.flatMap((id) => ['-f', `ids[]=${id}`]),
    ],
    {cwd, timeoutSeconds: HISTORY_TIMEOUT_SECONDS}
  );

  if (result.exitCode !== 0) return false;

  let nodes: unknown;

  try {
    nodes = (JSON.parse(result.stdout) as {data?: {nodes?: unknown}}).data
      ?.nodes;
  } catch {
    return false;
  }

  if (!Array.isArray(nodes)) return false;

  for (const node of nodes) {
    const entry = revisionsOf(node);

    if (entry !== null) revisions.set(...entry);
  }

  return true;
};

/**
 * Every revision of each named comment, newest first, keyed by the comment's
 * GraphQL node id; a comment never edited has none. Null when any read fails,
 * so a caller never takes a partial history as whole.
 */
export const readCommentRevisions = (
  cwd: string,
  ids: readonly string[]
): Map<string, CommentRevision[]> | null => {
  const revisions = new Map<string, CommentRevision[]>();

  for (let start = 0; start < ids.length; start += IDS_PER_QUERY) {
    if (!readBatch(cwd, ids.slice(start, start + IDS_PER_QUERY), revisions)) {
      return null;
    }
  }

  return revisions;
};
