/** One bounded `gh api` call of the finding threads; a refusal is an answer, never a throw. */
import {z} from 'zod';
import {runBoundedAsync} from './bounded-run.js';
import type {Effects} from './effects.js';
import {GH_TIMEOUT_SECONDS, parseJson} from './step-helpers.js';

export type ThreadsGitHub = {
  effects: Effects;
  /** Told of each call GitHub refused, with its reason. */
  onFailure: (call: string, reason: string) => void;
  pr: number;
  root: string;
};

type Answer = {json: unknown; reason?: string};

export const callApi = async (
  {effects, root}: ThreadsGitHub,
  args: readonly string[],
  body?: object
): Promise<Answer> => {
  try {
    const {exitCode, stderr, stdout} = await runBoundedAsync(
      {effects, root},
      GH_TIMEOUT_SECONDS,
      {
        argv: [
          'gh',
          'api',
          ...args,
          ...(body === undefined ? [] : ['--input', '-']),
        ],
        ...(body !== undefined && {input: JSON.stringify(body)}),
      }
    );

    return {
      json: parseJson(stdout),
      // The body says why GitHub refused; `gh` prints only its status.
      ...(exitCode !== 0 && {
        reason: `exit ${exitCode}: ${stderr.trim()} ${stdout.trim()}`.slice(
          0,
          500
        ),
      }),
    };
  } catch (error: unknown) {
    return {json: undefined, reason: String(error)};
  }
};

const dataSchema = z.object({data: z.record(z.string(), z.unknown())});

/** Runs one document. The fields that came back: one refused field leaves the others beside its null. */
export const callGraphql = async (
  github: ThreadsGitHub,
  query: string,
  variables: Record<string, unknown>
): Promise<{data: Record<string, unknown>; reason?: string}> => {
  const answer = await callApi(github, ['graphql'], {query, variables});
  const parsed = dataSchema.safeParse(answer.json);

  return {
    data: parsed.success ? parsed.data.data : {},
    ...(answer.reason !== undefined && {reason: answer.reason}),
  };
};
