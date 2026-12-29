/** The links from the rows of the run's review to its line comments. */
import type {RowLinks} from '../residue/left-row.js';
import {weakTestSummary} from './comment-format.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import type {ThreadsRun} from './finding-threads-run.js';
import {isAbout} from './finding-threads-store.js';
import type {FindingThread} from './finding-threads-store.js';
import {repositoryView} from './publish-comments.js';
import {rowLinks, withCommentLinks} from './row-links.js';
import type {CommentOf} from './row-links.js';
import type {Finding} from './state.js';

// The findings of the run that hold `thread`.
const holdersOf = (
  run: ThreadsRun | undefined,
  thread: FindingThread
): Finding[] =>
  [...(run?.known ?? [])]
    .filter(([, held]) => held === thread)
    .map(([finding]) => finding);

/**
 * Finds a row's line comment among the run's threads. The same words can stand
 * on several lines of a file, so a thread on another line is a row's only when a
 * finding of that row holds it, when the row names no line, or when it is the one
 * thread with those words and no finding of the run holds it: an accept's row
 * keeps the line it parked on, while the thread's line moves. A test-value row
 * words its test otherwise than the thread does, so the test's name pairs them.
 */
export const commentOfRun =
  (run: ThreadsRun | undefined): CommentOf =>
  ({file, lines, summary, testName}) => {
    const linkable = (run?.threads ?? []).filter(
      (thread) => thread.commentId !== undefined && !thread.isSecurity
    );
    // By the thread's words: a rerun holds no finding for a test an earlier
    // run raised.
    const ofTest =
      testName === undefined ? undefined : (
        linkable.findLast((thread) =>
          isAbout(thread, {file, summary: weakTestSummary(testName)})
        )
      );

    if (ofTest !== undefined) return ofTest.commentId;

    const threads = linkable.filter((thread) =>
      isAbout(thread, {file, summary})
    );
    const onLine = threads.find(({line}) => lines.includes(line));

    return (
      onLine ??
      threads.findLast((thread) => {
        const holders = holdersOf(run, thread);

        return (
          lines.every((line) => line <= 0) ||
          (threads.length === 1 && holders.length === 0) ||
          holders.some(({line = 0}) => lines.includes(line))
        );
      })
    )?.commentId;
  };

/** Where the rows link before any fix; undefined, and logged, when GitHub does not name the repository. */
export const earlyLinks = (
  run: ThreadsRun,
  github: ThreadsGitHub
): RowLinks | undefined => {
  const context = {effects: github.effects, root: run.context.root};

  try {
    return withCommentLinks(
      rowLinks(context, {
        head: run.context.preAuditHead,
        prHead: undefined,
        repository: repositoryView(context),
      }),
      github.pr,
      commentOfRun(run)
    );
  } catch (error: unknown) {
    github.onFailure('read the repository', String(error));

    return undefined;
  }
};
