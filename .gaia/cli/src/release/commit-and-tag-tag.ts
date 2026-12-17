import {EXIT_CODES} from '../exit.js';
import type {CommandRunner} from '../util/run-process.js';
import {passthroughFailure, stepSucceeded} from './commit-and-tag-steps.js';
import type {Step} from './commit-and-tag-steps.js';

const RELEASE_TAG_PATTERN = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const VERSION_MAJOR_PATTERN = /^(0|[1-9]\d*)\./u;

type FenceVerdict =
  {highestTag: string; ok: false} | {ok: false; unparseable: true} | {ok: true};

const parseReleaseTag = (name: string): [number, number, number] | null => {
  const match = RELEASE_TAG_PATTERN.exec(name);

  if (match === null) return null;

  return [Number(match[1]), Number(match[2]), Number(match[3])];
};

const compareReleaseTags = (
  left: [number, number, number],
  right: [number, number, number]
): number => left[0] - right[0] || left[1] - right[1] || left[2] - right[2];

/**
 * Decides whether tagging `version` is allowed given every tag name seen.
 * Only plain `vX.Y.Z` names count; the guard exists because a 1.x
 * `/update-gaia` resolves the newest-created release, so a lower major
 * published after a higher one routes 1.x adopters past the 2.0.0 fence.
 */
export const checkReleaseFence = (
  version: string,
  tagNames: readonly string[]
): FenceVerdict => {
  const majorMatch = VERSION_MAJOR_PATTERN.exec(version);

  if (majorMatch === null) return {ok: false, unparseable: true};

  const newMajor = Number(majorMatch[1]);
  let highest: undefined | {name: string; parts: [number, number, number]};

  for (const name of tagNames) {
    const parts = parseReleaseTag(name);

    if (
      parts !== null &&
      (highest === undefined || compareReleaseTags(parts, highest.parts) > 0)
    ) {
      highest = {name, parts};
    }
  }

  if (highest !== undefined && newMajor < highest.parts[0]) {
    return {highestTag: highest.name, ok: false};
  }

  return {ok: true};
};

/**
 * Local tags plus origin's tags, or `null` when origin cannot be read. A run
 * that cannot see origin cannot know whether it is publishing under a higher
 * major, so the caller refuses instead of falling back to local tags alone.
 */
const collectTagNames = (ctx: TagContext): null | string[] => {
  const names: string[] = [];
  const localResult = ctx.runner('git', ['tag', '-l', 'v*'], {cwd: ctx.cwd});

  if (stepSucceeded(localResult)) {
    names.push(...localResult.stdout.split('\n').map((line) => line.trim()));
  }

  const remoteResult = ctx.runner('git', ['ls-remote', '--tags', 'origin'], {
    cwd: ctx.cwd,
  });

  if (!stepSucceeded(remoteResult)) return null;

  for (const line of remoteResult.stdout.split('\n')) {
    const reference = line.split('\t', 2)[1]?.trim();

    if (
      reference !== undefined &&
      reference.startsWith('refs/tags/') &&
      !reference.endsWith('^{}')
    ) {
      names.push(reference.slice('refs/tags/'.length));
    }
  }

  return names;
};

export type TagContext = {
  cwd: string;
  noPush: boolean;
  runner: CommandRunner;
  version: string;
};

export const runTagMode = (ctx: TagContext): number => {
  const tagName = `v${ctx.version}`;
  const message = `Release v${ctx.version}`;

  const tagNames = collectTagNames(ctx);

  if (tagNames === null) {
    process.stderr.write(
      `REFUSED: could not read origin's tags, so ${tagName} cannot be checked against the highest existing release. Nothing was tagged. Check the network and the origin remote, then re-run.\n`
    );

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const verdict = checkReleaseFence(ctx.version, tagNames);

  if (!verdict.ok) {
    process.stderr.write(
      'unparseable' in verdict ?
        `REFUSED: package.json version "${ctx.version}" has no parseable major. Nothing was tagged.\n`
      : `REFUSED: ${tagName} has a lower major than the existing release tag ${verdict.highestTag}. A 1.x /update-gaia resolves the newest-created release, so publishing a lower major after a higher one routes 1.x adopters past the 2.0.0 fence. Nothing was tagged.\n`
    );

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const tagStep: Step = {
    args: ['tag', '-a', tagName, '-m', message],
    command: 'git',
  };
  const tagResult = ctx.runner(tagStep.command, tagStep.args, {cwd: ctx.cwd});

  if (!stepSucceeded(tagResult)) return passthroughFailure(tagResult, tagStep);

  if (!ctx.noPush) {
    const pushStep: Step = {
      args: ['push', 'origin', tagName],
      command: 'git',
    };
    const pushResult = ctx.runner(pushStep.command, pushStep.args, {
      cwd: ctx.cwd,
    });

    if (!stepSucceeded(pushResult))
      return passthroughFailure(pushResult, pushStep);
  }

  process.stdout.write(
    `commit-and-tag: tagged ${tagName}${ctx.noPush ? ' (push skipped)' : ' and pushed'}\n`
  );

  return EXIT_CODES.OK;
};
