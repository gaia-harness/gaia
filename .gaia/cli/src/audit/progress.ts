/**
 * The audit's progress while it runs. Each new stage posts a pending
 * `GAIA-Audit progress` status on the audited head, logs a `stage` event, and
 * with `--progress` prints one stderr line. While a stage lasts, its status is
 * posted again at an interval, so the minutes it shows go on. Nothing reaches
 * stdout. Each step's start and end also go to the file GAIA's mod draws
 * (`progress-file.ts`).
 */
import {money} from './comment-format.js';
import type {Effects} from './effects.js';
import {runBoundedAsync} from './gate.js';
import {createProgressFile} from './progress-file.js';
import type {Stop} from './run-stop.js';
import {appendEvent} from './state.js';
import {GH_TIMEOUT_SECONDS, git} from './step-helpers.js';

// GitHub refuses a status description over 140 characters.
export const STATUS_DESCRIPTION_LIMIT = 139;

const CLEARED_DESCRIPTION = 'audit ended without a verdict on this commit';
const FINISHED_DESCRIPTION = 'audit finished; the verdict is on GAIA-Audit';

// Never `GAIA-Audit` itself: that context is a required check, and the CI wait
// holds on a pending one, which only the publish after the wait would replace.
const PROGRESS_CONTEXT = 'GAIA-Audit progress';

// GitHub takes 1,000 statuses for one commit and context, so the shown minutes
// may lag by this much.
const REFRESH_MILLISECONDS = 5 * 60_000;

/** The `gh` command that posts one audit status, `GAIA-Audit` unless named. */
export const auditStatusCommand = (status: {
  context?: string;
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
  `context=${status.context ?? 'GAIA-Audit'}`,
  '-f',
  `description=${status.description.slice(0, STATUS_DESCRIPTION_LIMIT)}`,
];

export type Progress = {
  /** Closes each pending status: finished on a head with a verdict, else error. */
  clear: () => Promise<void>;
  /**
   * Logs how a flow that threw stopped. When that fails the run never reaches
   * `whilePublishing`, so the file GAIA's mod draws is removed here: its renewal
   * timer would keep the process up.
   */
  recordStop: (stop: Stop) => void;
  /** After `stop`, names the head whose verdict status publish just posted. */
  settle: (sha: string) => void;
  /** Announces a stage, with the model at work in it; a repeat of the current one does nothing. */
  stage: (name: string, model?: string) => void;
  /** Notes a step's start for GAIA's mod; the returned function notes its end. */
  startStep: (name: string) => () => void;
  /** Ends announcing and waits out the status post still in flight. */
  stop: () => Promise<void>;
  /**
   * Runs the closing part of a run as the `Posting result` step, then removes the
   * file GAIA's mod draws, also when that part throws: its renewal timer would
   * keep the process up.
   */
  whilePublishing: <T>(finish: () => Promise<T>) => Promise<T>;
};

/** The stage a step label belongs to: `Judge: X` and `Fix, round 2` are `Judge` and `Fixing`. */
export const stageOf = (label: string): string => {
  const name = (label.split(/:|,| \(/u, 1)[0] ?? label).trim();

  return name === 'Fix' ? 'Fixing' : name;
};

export const createProgress = (context: {
  auditFolder: string;
  /** The CLI's own cost of the calls so far, in USD. */
  costSoFar: () => number;
  effects: Effects;
  /** `--progress`: print each stage to stderr. */
  isVerbose: boolean;
  mainRoot: string;
  pr: number;
  root: string;
  /** The Claude Code session that started the audit, when one did. */
  sessionId?: string;
}): Progress => {
  const {auditFolder, effects, isVerbose, root} = context;
  const startedAt = effects.now().getTime();
  const progressFile = createProgressFile(context);
  // Every head a pending status landed on: no ending may leave one pending.
  const pendingHeads = new Set<string>();
  const verdictHeads = new Set<string>();
  let current = '';
  let isStopped = false;
  // One post at a time, and only the newest stage: posts never land out of
  // order, and sibling calls announcing in turn cannot queue a burst.
  let latest: undefined | {description: string; sha: string};
  let posting: Promise<void> | undefined;
  let cancelRefresh: (() => void) | undefined;

  const post = async (
    sha: string,
    state: 'error' | 'pending' | 'success',
    description: string
  ) =>
    runBoundedAsync(
      {effects, root},
      GH_TIMEOUT_SECONDS,
      auditStatusCommand({
        context: PROGRESS_CONTEXT,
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

  // Posts the current stage with the minutes and cost of now, and again after
  // each interval until the next stage or the end.
  const announce = (): string => {
    cancelRefresh?.();
    cancelRefresh = effects.setTimer(REFRESH_MILLISECONDS, announce);

    const minutes = Math.floor((effects.now().getTime() - startedAt) / 60_000);
    const description = `${current} · ${minutes} min · ${money(context.costSoFar())}`;
    const sha = git({effects, root}, 'rev-parse', 'HEAD').stdout.trim();

    if (sha !== '') {
      latest = {description, sha};
      posting ??= drain();
    }

    return description;
  };

  return {
    clear: async () => {
      const heads = [...pendingHeads];

      pendingHeads.clear();
      // Best effort: a head that refuses the post stays pending until the
      // next run's status replaces it.
      await Promise.allSettled(
        heads.map(async (sha) =>
          verdictHeads.has(sha) ?
            post(sha, 'success', FINISHED_DESCRIPTION)
          : post(sha, 'error', CLEARED_DESCRIPTION)
        )
      );
    },
    recordStop: (stop) => {
      try {
        appendEvent(effects, auditFolder, {kind: 'stop', ...stop});
      } catch (error: unknown) {
        progressFile.remove();

        throw error;
      }
    },
    settle: (sha) => {
      verdictHeads.add(sha);
    },
    stage: (name, model) => {
      const shown = model === undefined ? name : `${name} (${model})`;

      if (isStopped || shown === current) return;

      current = shown;
      appendEvent(effects, auditFolder, {kind: 'stage', model, stage: name});

      const description = announce();

      if (isVerbose) process.stderr.write(`gaia audit: ${description}\n`);
    },
    startStep: progressFile.startStep,
    stop: async () => {
      isStopped = true;
      cancelRefresh?.();
      latest = undefined;
      await posting;
    },
    whilePublishing: async (finish) => {
      progressFile.startStep('Posting result');

      try {
        return await finish();
      } finally {
        progressFile.remove();
      }
    },
  };
};
