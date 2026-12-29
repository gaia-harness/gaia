/**
 * The audit's review on the pull request: its summary as the body, and a thread
 * for each finding on its line, answered and resolved as the audit settles it.
 * What a thread is owed comes from the run's own findings and the local thread
 * file, never from what GitHub shows, where anyone may write. Only a summary
 * that did not land or was withheld reaches the verdict: any other failure is
 * logged, and the next look tries an answer again.
 */
import type {ReviewTarget} from './audit-review.js';
import {newAuditReview} from './audit-review.js';
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {answerThreads, lookUpIds} from './finding-threads-answer.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {openReview, writeSummary} from './finding-threads-open.js';
import type {SummaryPost} from './finding-threads-open.js';
import {refreshThreads, saveThreads} from './finding-threads-run.js';
import type {ThreadsContext, ThreadsRun} from './finding-threads-run.js';
import {readThreads} from './finding-threads-store.js';
import {logEvent} from './state.js';

export type FindingThreads = {
  /**
   * Answers each finding settled since the last look, after the verdict too. A
   * clean verdict's summary, `published`, also answers and resolves what is
   * still open, except an earlier run's thread whose code this run did not
   * review and whose finding it does not carry.
   */
  answer: (effects: Effects, published?: AuditSummary) => Promise<void>;
  /**
   * Makes the run's summary the body of its review, posting it when there is
   * none. Throws when the summary did not land. True when the body the pull
   * request then holds is a withheld one.
   */
  postSummary: (effects: Effects, post: Omit<SummaryPost, 'run'>) => boolean;
  /** Posts the review with the first findings, before any fix, and answers each finding settled since. */
  sync: (effects: Effects) => Promise<void>;
};

/** The run's last answers on its threads, then a clean verdict's. */
export const finishThreads = async (
  threads: FindingThreads,
  effects: Effects,
  published: AuditSummary | undefined
): Promise<void> => {
  await threads.answer(effects);

  if (published?.verdict === 'clean') await threads.answer(effects, published);
};

/**
 * The run's shared state; undefined when the local thread file or GitHub cannot
 * say which threads there are, since a guess could open a second one for a finding.
 */
const openRun = (
  context: ThreadsContext,
  github: ThreadsGitHub
): ThreadsRun | undefined => {
  const threads = readThreads({...context, effects: github.effects});

  if (threads === undefined) {
    github.onFailure('read the local thread file', 'it cannot be read');

    return undefined;
  }

  const run: ThreadsRun = {
    context,
    dropped: new Set(),
    known: new Map(),
    opening: [],
    threads,
  };

  // An earlier run got no answer to these posts: each is on the pull request
  // by now, or never will be.
  if (threads.some(({reviewId}) => reviewId === undefined)) {
    if (!lookUpIds(run, github)) return undefined;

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
  const review = newAuditReview();
  let run: ThreadsRun | undefined;

  const targetWith = (effects: Effects): ReviewTarget => ({
    github: {
      effects,
      onFailure: (call, reason) => {
        logEvent(
          {auditFolder: context.auditFolder, effects},
          {call, kind: 'finding-threads-failed', reason}
        );
      },
      pr: context.pr,
      root: context.root,
    },
    pullRequest: context.pullRequestId,
    review,
  });

  const guarded = async (
    {github}: ReviewTarget,
    step: (opened: ThreadsRun) => Promise<void>
  ): Promise<void> => {
    try {
      run ??= openRun(context, github);

      if (run !== undefined) await step(run);
    } catch (error: unknown) {
      github.onFailure('update the threads', String(error));
    }
  };

  // The run with its threads matched again; undefined when they cannot be read.
  const refreshedRun = ({github}: ReviewTarget): ThreadsRun | undefined => {
    try {
      run ??= openRun(context, github);

      if (run !== undefined) refreshThreads(run, github);

      return run;
    } catch (error: unknown) {
      github.onFailure('update the threads', String(error));

      return undefined;
    }
  };

  return {
    answer: async (effects, published) => {
      const target = targetWith(effects);

      await guarded(target, async (opened) =>
        answerThreads(opened, target.github, published)
      );
    },
    postSummary: (effects, post) => {
      const target = targetWith(effects);

      return writeSummary(target, {...post, run: refreshedRun(target)});
    },
    sync: async (effects) => {
      const target = targetWith(effects);

      await guarded(target, async (opened) => {
        refreshThreads(opened, target.github);
        openReview(opened, target);
        await answerThreads(opened, target.github);
      });
    },
  };
};
