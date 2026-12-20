/**
 * One model call: a headless `claude -p` in its own process group, its own
 * folder and its own spending limit. It reads the judged tree and writes only
 * in that folder.
 */
import path from 'node:path';
import {parseChildOutput, refusalOf} from '../audit/child-output.js';
import {withTemporaryRoot} from '../audit/effects.js';
import type {Effects} from '../audit/effects.js';
import {DEADLINE_EXIT_CODE, superviseChild} from '../audit/supervise.js';
import type {ChildRegistry} from '../audit/supervise.js';
import type {ModelFamily} from '../fitness/types.js';
import {readJson, writeJson} from './run-store.js';
import {CLAIM_KINDS} from './types.js';
import {fiveHourReset} from './usage.js';
import type {WindowReset} from './usage.js';

export type Model = Exclude<ModelFamily, 'fable' | 'unresolved'>;

type CallOutcome = {
  /** Means nothing when there is a `problem`. */
  answer: unknown;
  costUsd: number;
  /** When the five-hour limit that refused the call resets. */
  fiveHourReset?: WindowReset;
  isCostAssumed: boolean;
  isRateLimited: boolean;
  problem?: string;
};

type CallRequest = {
  brief: string;
  /** Unique per attempt. */
  folder: string;
  input: readonly unknown[];
  model: Model;
  mostUsd: number;
  root: string;
};

// The slowest batch of the earlier passes took about 20 minutes; past half an
// hour one has stalled.
const DEADLINE_SECONDS = 1800;

const GIT_READS = ['blame', 'cat-file', 'diff', 'log', 'ls-files', 'show'];

const BRIEFS = '.gaia/cli/src/truth/briefs';

// `git grep` stays out: its `-O` runs a program, and the Grep tool covers it.
// `sed` stays out: it can write a file, and the Read tool takes a line range.
const settingsFor = (folder: string): object => ({
  permissions: {
    allow: [
      'Read',
      'Grep',
      'Glob',
      `Edit(/${path.join(folder, '**')})`,
      ...['ls', 'wc', 'jq', 'grep', 'bash -n'].map(
        (command) => `Bash(${command}:*)`
      ),
      ...GIT_READS.map((verb) => `Bash(git ${verb}:*)`),
    ],
    deny: [
      'Bash(git * --output*)',
      'Bash(git * --ext-diff*)',
      'Bash(git -c *)',
    ],
  },
});

const KINDS = Object.entries(CLAIM_KINDS)
  .map(([kind, meaning]) => `- \`${kind}\`: ${meaning}`)
  .join('\n');

/** The brief's text, with what every call needs to know appended. */
const promptFor = (
  effects: Effects,
  repoRoot: string,
  {brief, folder, input, root}: CallRequest
): string => {
  const text = effects.readFile(path.join(repoRoot, BRIEFS, `${brief}.md`));

  if (text === undefined) throw new Error(`cannot read the ${brief} brief`);

  return `${text.trim().replace('{{KINDS}}', KINDS)}

## This batch

- ROOT: \`${root}\`. Every path in the input is relative to it.
- Input: \`${path.join(folder, 'in.json')}\`, a JSON array of ${input.length} rows.
- Output: write your JSON array with the Write tool, not a shell command, to \`${path.join(folder, 'out.json')}\`. The file is JSON, not Markdown. Put any helper file in \`${folder}\`.
`;
};

export const callModel = async (
  {
    children,
    effects,
    repoRoot,
  }: {children: ChildRegistry; effects: Effects; repoRoot: string},
  request: CallRequest
): Promise<CallOutcome> => {
  const {folder, input, model, mostUsd, root} = request;
  const prompt = promptFor(effects, repoRoot, request);
  const temporary = path.join(folder, 'tmp');
  const stdoutFile = path.join(folder, 'result.json');
  const settingsFile = path.join(folder, 'settings.json');

  effects.mkdir(temporary);
  writeJson(effects, path.join(folder, 'in.json'), input);
  writeJson(effects, settingsFile, settingsFor(folder));

  const exitCode = await superviseChild(
    {children, effects},
    () =>
      withTemporaryRoot(effects, temporary).spawnDetached({
        args: [
          '-p',
          prompt,
          '--output-format',
          'json',
          '--model',
          model,
          '--max-budget-usd',
          String(mostUsd),
          '--setting-sources',
          'user',
          '--strict-mcp-config',
          '--permission-mode',
          'dontAsk',
          '--restricted',
          '--tools',
          'Read,Grep,Glob,Bash,Write,Edit',
          '--add-dir',
          folder,
          '--settings',
          settingsFile,
        ],
        command: 'claude',
        cwd: root,
        env: process.env,
        stderrFile: path.join(folder, 'stderr.txt'),
        stdoutFile,
      }),
    DEADLINE_SECONDS
  );
  const output = parseChildOutput(effects.readFile(stdoutFile));
  const result = typeof output.result === 'string' ? output.result : '';
  const isError = exitCode !== 0 || output.is_error === true;
  const isRateLimited = isError && refusalOf(output) === 'limit';
  const answer = readJson(effects, path.join(folder, 'out.json'));

  return {
    answer,
    // A killed call reports no cost, so it counts as all it had reserved.
    costUsd: output.total_cost_usd ?? mostUsd,
    fiveHourReset:
      isRateLimited ? fiveHourReset(result, effects.now()) : undefined,
    isCostAssumed: output.total_cost_usd === undefined,
    isRateLimited,
    ...(isError && {
      problem:
        exitCode === DEADLINE_EXIT_CODE ?
          `stopped after ${DEADLINE_SECONDS / 60} minutes`
        : result || `claude exited ${exitCode}`,
    }),
    ...(!isError &&
      answer === undefined && {problem: 'left no readable out.json'}),
  };
};
