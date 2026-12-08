/**
 * The audit's progress while it runs. Each new stage posts a pending
 * GAIA-Audit status on the audited head, logs a `stage` event, and with
 * `--progress` prints one stderr line. Nothing reaches stdout, so a session
 * that reads only the verdict line takes in no more than before.
 */
import {GH_TIMEOUT_SECONDS} from './build-cost.js';
import {money} from './comment-format.js';
import type {Effects} from './effects.js';
import {runBoundedAsync} from './gate.js';
import {appendEvent} from './state.js';
import {git} from './step-helpers.js';

// GitHub refuses a status description over 140 characters.
export const STATUS_DESCRIPTION_LIMIT = 139;

const CLEARED_DESCRIPTION = 'audit ended without a verdict on this commit';

/** The `gh` command that posts one GAIA-Audit status. */
export const auditStatusCommand = (status: {
  description: string;
  /** `owner/name`, or `{owner}/{repo}` for gh to fill from the working tree. */
  repository: string;
  sha: string;
  state: 'error' | 'failure' | 'pending' | 'success';
}): string[] => [
  'gh',
  'api',
  '--method',
  'POST',
  `repos/${status.repository}/statuses/${status.sha}`,
  '-f',
  `state=${status.state}`,
  '-f',
  'context=GAIA-Audit',
  '-f',
  `description=${status.description.slice(0, STATUS_DESCRIPTION_LIMIT)}`,
];

export type Progress = {
  /** Marks each head still pending as ended without a verdict. */
  clear: () => Promise<void>;
  /** After `stop`, removes the head whose verdict status publish just posted. */
  settle: (sha: string) => void;
  /** Announces a stage; a repeat of the current one does nothing. */
  stage: (name: string) => void;
  /** Ends announcing and waits out the status post still in flight. */
  stop: () => Promise<void>;
};

/** The stage a step label belongs to: `Judge: X` and `Fix, round 2` are `Judge` and `Fix`. */
export const stageOf = (label: string): string =>
  (label.split(/:|,| \(/u, 1)[0] ?? label).trim();

export const createProgress = (context: {
  auditFolder: string;
  /** The CLI's own cost of the calls so far, in USD. */
  costSoFar: () => number;
  effects: Effects;
  /** `--progress`: print each stage to stderr. */
  isVerbose: boolean;
  root: string;
}): Progress => {
  const {auditFolder, effects, isVerbose, root} = context;
  const startedAt = effects.now().getTime();
  // Every head a pending status landed on: an ending with no verdict on one
  // must not leave it pending.
  const pendingHeads = new Set<string>();
  let current = '';
  let isStopped = false;
  // One post at a time, and only the newest stage: posts never land out of
  // order, and sibling calls announcing in turn cannot queue a burst.
  let latest: undefined | {description: string; sha: string};
  let posting: Promise<void> | undefined;

  const post = async (
    sha: string,
    state: 'error' | 'pending',
    description: string
  ) =>
    runBoundedAsync(
      {effects, root},
      GH_TIMEOUT_SECONDS,
      auditStatusCommand({
        description,
        repository: '{owner}/{repo}',
        sha,
        state,
      })
    );

  const drain = async (): Promise<void> => {
    while (latest !== undefined) {
      const {description, sha} = latest;

      latest = undefined;
      // The host refuses a commit not yet pushed; that refusal is ignored.
      // eslint-disable-next-line no-await-in-loop -- one post at a time keeps them in order
      const result = await post(sha, 'pending', description).catch(
        () => undefined
      );

      if (result?.exitCode === 0) pendingHeads.add(sha);
    }

    posting = undefined;
  };

  return {
    clear: async () => {
      const heads = [...pendingHeads];

      pendingHeads.clear();
      // Best effort: a head that refuses the post stays pending until the
      // next run's status replaces it.
      await Promise.allSettled(
        heads.map(async (sha) => post(sha, 'error', CLEARED_DESCRIPTION))
      );
    },
    settle: (sha) => {
      pendingHeads.delete(sha);
    },
    stage: (name) => {
      if (isStopped || name === current) return;

      current = name;

      const minutes = Math.floor(
        (effects.now().getTime() - startedAt) / 60_000
      );
      const description = `${name} · ${minutes} min · ${money(context.costSoFar())}`;

      appendEvent(effects, auditFolder, {kind: 'stage', stage: name});
      if (isVerbose) process.stderr.write(`gaia audit: ${description}\n`);

      const sha = git({effects, root}, 'rev-parse', 'HEAD').stdout.trim();

      if (sha === '') return;

      latest = {description, sha};
      posting ??= drain();
    },
    stop: async () => {
      isStopped = true;
      latest = undefined;
      await posting;
    },
  };
};
