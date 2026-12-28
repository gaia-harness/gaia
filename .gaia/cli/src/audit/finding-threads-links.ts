/** The links from the rows of the run's review to its line comments. */
import type {RowLinks} from '../residue/left-row.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import type {ThreadsRun} from './finding-threads-run.js';
import {isAbout} from './finding-threads-store.js';
import {repositoryView} from './publish-comments.js';
import {rowLinks, withCommentLinks} from './row-links.js';
import type {CommentOf} from './row-links.js';

/** Finds a row's line comment among the run's threads. The same words can stand on several lines of a file. */
export const commentOfRun =
  (run: ThreadsRun | undefined): CommentOf =>
  ({file, lines, summary}) => {
    const threads = (run?.threads ?? []).filter(
      (thread) =>
        thread.commentId !== undefined &&
        !thread.isSecurity &&
        isAbout(thread, {file, summary})
    );

    return (threads.find(({line}) => lines.includes(line)) ?? threads.at(-1))
      ?.commentId;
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
