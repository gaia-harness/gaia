/** Where the summary comment's titles link, and which rows may link at all. */
import type {RowLinks} from '../residue/left-row.js';
import {runBounded} from './gate.js';
import type {FlowContext} from './state.js';
import {GH_TIMEOUT_SECONDS, git} from './step-helpers.js';

type LinkTarget = {
  head: string;
  /** The pull request's head on GitHub; undefined when the run did not read it. */
  prHead: string | undefined;
  repository: {name: string; url: string};
};

/**
 * A title links to the audited head only when GitHub holds that commit and the
 * finding's line still counts there: its file did not change since the commit
 * the finding was raised at. Anything unread or unknown leaves it plain text.
 */
export const rowLinks = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  {head, prHead, repository}: LinkTarget
): RowLinks => {
  let isHeld = prHead === head ? true : undefined;
  const unchanged = new Map<string, boolean>();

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
    isCurrent: (file, raisedAt) =>
      raisedAt !== undefined && isUnchanged(file, raisedAt) && isOnGitHub(),
    repositoryUrl: repository.url,
  };
};
