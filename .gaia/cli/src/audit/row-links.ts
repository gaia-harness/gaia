/** Where the summary's titles link, and which rows may link at all. */
import type {LeftRow, RowLinks} from '../residue/left-row.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {runBounded} from './gate.js';
import type {TrackedIndex} from './repo-relative.js';
import {growIndex, trackedPath} from './repo-relative.js';
import type {FlowContext} from './state.js';
import {GH_TIMEOUT_SECONDS, git} from './step-helpers.js';

type LinkTarget = {
  head: string;
  /** The pull request's head on GitHub; undefined when the run did not read it. */
  prHead: string | undefined;
  repository: {name: string; url: string};
};

/**
 * A title links to the audited head only when GitHub holds that commit, the
 * cited value names a file there, and the finding's line still counts: the file
 * did not change since the commit the finding was raised at. Anything unread or
 * unknown leaves it plain text.
 */
export const rowLinks = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  {head, prHead, repository}: LinkTarget
): RowLinks => {
  let isHeld = prHead === head ? true : undefined;
  let tracked: TrackedIndex | undefined;
  const unchanged = new Map<string, boolean>();

  // A reviewer may cite `a.ts:12`; only the file it names has a page. A failed
  // listing leaves the index empty, so nothing links.
  const fileAtHead = (cited: string): string | undefined => {
    if (tracked === undefined) {
      tracked = {files: new Set(), longest: 0};

      const listing = git(
        context,
        ...gitZArgs('ls-tree', ['-r', '--name-only', head])
      );

      if (listing.exitCode === 0) {
        growIndex(tracked, splitZStream(listing.stdout));
      }
    }

    return trackedPath(cited, tracked);
  };

  const isOnGitHub = (): boolean => {
    if (isHeld === undefined) {
      const commit = runBounded(context, GH_TIMEOUT_SECONDS, [
        'gh',
        'api',
        `repos/${repository.name}/commits/${head}`,
        '--jq',
        '.sha',
      ]);

      isHeld = commit.exitCode === 0 && commit.stdout.trim() === head;
    }

    return isHeld;
  };

  const isUnchanged = (file: string, raisedAt: string): boolean => {
    if (raisedAt === head) return true;

    const key = `${raisedAt}\0${file}`;
    const known = unchanged.get(key);

    if (known !== undefined) return known;

    const diff = git(
      context,
      'diff',
      '--name-only',
      '--no-ext-diff',
      raisedAt,
      head,
      '--',
      // Literal, so a glob character in the name matches no other file.
      `:(literal)${file}`
    );
    const isSame = diff.exitCode === 0 && diff.stdout.trim() === '';

    unchanged.set(key, isSame);

    return isSame;
  };

  return {
    head,
    linkedFile: (cited, raisedAt) => {
      if (raisedAt === undefined) return undefined;

      const file = fileAtHead(cited);

      return file !== undefined && isUnchanged(file, raisedAt) && isOnGitHub() ?
          file
        : undefined;
    },
    repositoryUrl: repository.url,
  };
};

/** The REST id of the line comment a row's finding has on the pull request, this run's or an earlier one's. */
export type CommentOf = (
  row: Pick<LeftRow, 'file' | 'lines' | 'summary' | 'testName'>
) => number | undefined;

/** `links`, with each row linked to its line comment on the pull request as `commentOf` finds it. */
export const withCommentLinks = (
  links: RowLinks,
  pr: number,
  commentOf: CommentOf
): RowLinks => ({
  ...links,
  commentUrl: (row) => {
    const comment = commentOf(row);

    return comment === undefined ? undefined : (
        `${links.repositoryUrl}/pull/${pr}#discussion_r${comment}`
      );
  },
});
