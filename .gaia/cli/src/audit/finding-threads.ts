/**
 * The findings on the pull request while the audit runs: one review thread for
 * each on its line, answered and resolved as the audit settles it. What a
 * thread is owed comes from the run's own findings and the local thread file,
 * never from what GitHub shows, where anyone may write. No failure here reaches
 * the audit: it is logged, and the next sync tries an answer again.
 */
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {answerThreads, lookUpIds} from './finding-threads-answer.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {openThreads} from './finding-threads-open.js';
import {refreshThreads, saveThreads} from './finding-threads-run.js';
import type {ThreadsContext, ThreadsRun} from './finding-threads-run.js';
import {readThreads} from './finding-threads-store.js';
import {logEvent} from './state.js';

export type FindingThreads = {
  /**
   * Once a verdict is published: a clean one answers and resolves what `sync`
   * leaves open, except an earlier run's thread whose code this run did not
   * review and whose finding it does not carry.
   */
  close: (effects: Effects, published: AuditSummary) => Promise<void>;
  /**
   * Records in the thread file the ids of the threads this run posted, which a
   * post's answer does not hold.
   */
  recordIds: (effects: Effects) => Promise<void>;
  /**
   * Opens a thread for each new finding, and answers each one settled since.
   * `isEnded`: the verdict is published, so a new review says the audit ended.
   */
  sync: (effects: Effects, isEnded?: boolean) => Promise<void>;
};

/** The run's last update of the threads, their ids, then their close when a verdict was published. */
export const finishThreads = async (
  threads: FindingThreads,
  effects: Effects,
  published: AuditSummary | undefined
): Promise<void> => {
  await threads.sync(effects, published !== undefined);
  await threads.recordIds(effects);

  if (published !== undefined) await threads.close(effects, published);
};

/**
 * The run's shared state; undefined when the local thread file or GitHub cannot
 * say which threads there are, since a guess could open a second one for a finding.
 */
const openRun = async (
  context: ThreadsContext,
  github: ThreadsGitHub
): Promise<ThreadsRun | undefined> => {
  const threads = readThreads({...context, effects: github.effects});

  if (threads === undefined) {
    github.onFailure('read the local thread file', 'it cannot be read');

    return undefined;
  }

  const run: ThreadsRun = {
    context,
    dropped: new Set(),
    hasPosted: false,
    known: new Map(),
    linesAt: new Map(),
    threads,
  };

  // An earlier run got no answer to these posts: each is on the pull request
  // by now, or never will be.
  if (threads.some(({reviewId}) => reviewId === undefined)) {
    if (!(await lookUpIds(run, github))) return undefined;

    for (const {key, reviewId} of threads) {
      if (reviewId === undefined) run.dropped.add(key);
    }

    run.threads = threads.filter(({reviewId}) => reviewId !== undefined);
    saveThreads(run, github);
  }

  return run;
};

export const createFindingThreads = (
  context: ThreadsContext
): FindingThreads => {
  let run: ThreadsRun | undefined;

  const guarded = async (
    effects: Effects,
    step: (opened: ThreadsRun, github: ThreadsGitHub) => Promise<void>
  ): Promise<void> => {
    const onFailure = (call: string, reason: string): void => {
      logEvent(
        {auditFolder: context.auditFolder, effects},
        {call, kind: 'finding-threads-failed', reason}
      );
    };

    try {
      const github = {effects, onFailure, pr: context.pr, root: context.root};

      run ??= await openRun(context, github);

      if (run !== undefined) await step(run, github);
    } catch (error: unknown) {
      onFailure('update the threads', String(error));
    }
  };

  return {
    close: async (effects, published) => {
      if (published.verdict !== 'clean') return;

      await guarded(effects, async (opened, github) =>
        answerThreads(opened, github, published)
      );
    },
    recordIds: async (effects) =>
      guarded(effects, async (opened, github) => {
        if (opened.hasPosted) await lookUpIds(opened, github);
      }),
    sync: async (effects, isEnded) =>
      guarded(effects, async (opened, github) => {
        refreshThreads(opened, github);
        await openThreads(opened, github, isEnded);
        await answerThreads(opened, github);
      }),
  };
};
