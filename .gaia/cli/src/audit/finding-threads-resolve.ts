/** Resolving and reopening the finding threads. */
import {callGraphql} from './finding-threads-api.js';
import type {ThreadsGitHub} from './finding-threads-api.js';

// The thread ids of the items whose own field, `item<index>`, came back: one
// refused item leaves the others to land.
export const landedOf = <Item extends {threadId: string}>(
  items: readonly Item[],
  data: Record<string, unknown>
): Set<string> =>
  new Set(
    items
      .filter((_item, index) => data[`item${index}`] != null)
      .map(({threadId}) => threadId)
  );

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
