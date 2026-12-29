/** One bounded `gh api` call of the audit's review and its threads; a refusal is an answer, never a throw. */
import {z} from 'zod';
import type {ProcessResult} from '../util/run-process.js';
import {runBounded, runBoundedAsync} from './bounded-run.js';
import type {Effects} from './effects.js';
import {GH_TIMEOUT_SECONDS, parseJson} from './step-helpers.js';

export type ThreadsGitHub = {
  effects: Effects;
  /** Logs a step that failed, with the reason. */
  onFailure: (call: string, reason: string) => void;
  pr: number;
  root: string;
};

type Answer = {json: unknown; reason?: string};

const request = (
  args: readonly string[],
  body?: object
): {argv: string[]; input?: string} => ({
  argv: ['gh', 'api', ...args, ...(body === undefined ? [] : ['--input', '-'])],
  ...(body !== undefined && {input: JSON.stringify(body)}),
});

const answerOf = ({exitCode, stderr, stdout}: ProcessResult): Answer => ({
  json: parseJson(stdout),
  // The body says why GitHub refused; `gh` prints only its status.
  ...(exitCode !== 0 && {
    reason: `exit ${exitCode}: ${stderr.trim()} ${stdout.trim()}`.slice(0, 500),
  }),
});

/** Waits for the answer, so that no interrupt lands between a call and what the caller records of it. */
export const callApi = (
  {effects, root}: ThreadsGitHub,
  args: readonly string[],
  body?: object
): Answer =>
  answerOf(
    runBounded({effects, root}, GH_TIMEOUT_SECONDS, request(args, body))
  );

type Fields = {data: Record<string, unknown>; reason?: string};

const dataSchema = z.object({data: z.record(z.string(), z.unknown())});

// The fields that came back: one refused field leaves the others beside its null.
const fieldsOf = ({json, reason}: Answer): Fields => {
  const parsed = dataSchema.safeParse(json);

  return {
    data: parsed.success ? parsed.data.data : {},
    ...(reason !== undefined && {reason}),
  };
};

/** Runs one document, as `callApi` does. */
export const callGraphql = (
  github: ThreadsGitHub,
  query: string,
  variables: Record<string, unknown>
): Fields => fieldsOf(callApi(github, ['graphql'], {query, variables}));

/** `callGraphql`, with an interrupt still heard while it waits. */
export const callGraphqlAsync = async (
  {effects, root}: ThreadsGitHub,
  query: string,
  variables: Record<string, unknown>
): Promise<Fields> =>
  fieldsOf(
    answerOf(
      await runBoundedAsync(
        {effects, root},
        GH_TIMEOUT_SECONDS,
        request(['graphql'], {query, variables})
      )
    )
  );

// Past this many pages of a hundred the read gives up, so a cursor that never
// ends cannot hold the audit.
const PAGES_LIMIT = 50;

/**
 * Every node of one of the pull request's connections, read as `node`.
 * Undefined, and logged as `call`, when a page cannot be read.
 */
export const readNodes = <Node>(
  github: ThreadsGitHub,
  pullRequest: string,
  {
    call,
    connection,
    fields,
    node,
  }: {
    call: string;
    connection: 'comments' | 'reviews' | 'reviewThreads';
    fields: string;
    node: z.ZodType<Node>;
  }
): Node[] | undefined => {
  const pageSchema = z.object({
    node: z.object({
      [connection]: z.object({
        nodes: z.array(node),
        pageInfo: z.object({
          endCursor: z.string().nullable(),
          hasNextPage: z.boolean(),
        }),
      }),
    }),
  });
  const read: Node[] = [];
  let after: null | string = null;

  for (let page = 0; page < PAGES_LIMIT; page += 1) {
    const {data, reason} = callGraphql(
      github,
      `query($id:ID!,$after:String){node(id:$id){... on PullRequest{${connection}(first:100,after:$after){pageInfo{endCursor hasNextPage} nodes{${fields}}}}}}`,
      {after, id: pullRequest}
    );
    const parsed = pageSchema.safeParse(data);
    const found = parsed.success ? parsed.data.node[connection] : undefined;

    if (found === undefined) {
      github.onFailure(call, reason ?? 'unexpected answer');

      return undefined;
    }

    read.push(...found.nodes);

    if (!found.pageInfo.hasNextPage || found.pageInfo.endCursor === null) break;

    after = found.pageInfo.endCursor;
  }

  return read;
};
