/**
 * The findings on the pull request while the audit runs: one review thread for
 * each on its line, answered and resolved as the audit settles it. What a
 * thread is owed comes from the run's own findings and the local thread file,
 * never from what GitHub shows, where anyone may write. No failure here reaches
 * the audit: it is logged, and the next sync tries an answer again.
 */
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {answerThreads} from './finding-threads-answer.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {openThreads} from './finding-threads-open.js';
import {refreshThreads} from './finding-threads-run.js';
import type {ThreadsContext, ThreadsRun} from './finding-threads-run.js';
import {readThreads} from './finding-threads-store.js';
import {logEvent} from './state.js';

export type FindingThreads = {
  /** Once a verdict is published: a clean one answers and resolves what `sync` leaves open. */
  close: (effects: Effects, published: AuditSummary) => Promise<void>;
  /** Opens a thread for each new finding, and answers each one settled since. */
  sync: (effects: Effects) => Promise<void>;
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
      const threads = run?.threads ?? readThreads({...context, effects});

      if (threads === undefined) {
        onFailure('read the local thread file', 'it cannot be read');

        return;
      }

      run ??= {
        context,
        fixedIn: new Map(),
        hasPosted: false,
        known: new Map(),
        linesAt: new Map(),
        refused: new Set(),
        threads,
      };

      await step(run, {effects, onFailure, pr: context.pr, root: context.root});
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
    sync: async (effects) =>
      guarded(effects, async (opened, github) => {
        refreshThreads(opened, github);
        await openThreads(opened, github);
        await answerThreads(opened, github);
      }),
  };
};
