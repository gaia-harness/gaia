/** The audit's summary comment, edited in place under its marker. */
import path from 'node:path';
import {SUMMARY_MARKER} from './comment.js';
import {runBounded} from './gate.js';
import type {PublishContext} from './publish.js';
import {GH_TIMEOUT_SECONDS, succeeded} from './step-helpers.js';

// `--paginate` makes one round trip per page of comments.
const COMMENT_LOOKUP_TIMEOUT_SECONDS = 180;

/** The PR's `owner/name`. */
export const repositoryName = (context: PublishContext): string => {
  const view = succeeded(
    'gh repo view',
    runBounded(context, GH_TIMEOUT_SECONDS, [
      'gh',
      'repo',
      'view',
      '--json',
      'nameWithOwner',
      '--jq',
      '.nameWithOwner',
    ])
  );
  const name = view.stdout.trim();

  if (name === '') throw new Error('gh repo view failed: no repository name');

  return name;
};

// The marker `.gaia/scripts/autonomy-park.sh` puts first in every park comment
// but a `question` one; publish-order.test.ts holds the two equal.
export const PARK_COMMENT_MARKER = '<!-- gaia:autonomy-park -->';

/**
 * Deletes this account's park comments on the PR. Never fails the publish: a
 * stale comment left behind is not worth losing a verdict over.
 */
export const removeParkComment = (
  context: PublishContext,
  repository: string
): void => {
  const {effects, pr, root} = context;
  const bounded = {cwd: root, timeoutSeconds: GH_TIMEOUT_SECONDS};
  const account = effects.run('gh', ['api', 'user', '--jq', '.login'], bounded);
  const login = account.stdout.trim();

  // Anyone can post a comment opening with the marker.
  if (account.exitCode !== 0 || !/^[\w-]+(?:\[bot\])?$/.test(login)) return;

  const found = runBounded(context, COMMENT_LOOKUP_TIMEOUT_SECONDS, [
    'gh',
    'api',
    `repos/${repository}/issues/${pr}/comments`,
    '--paginate',
    '--jq',
    `.[] | select(.user.login == "${login}" and ((.body // "") | startswith("${PARK_COMMENT_MARKER}"))) | .id`,
  ]);

  if (found.exitCode !== 0) return;

  for (const id of found.stdout.split('\n').filter((line) => line !== '')) {
    effects.run(
      'gh',
      [
        'api',
        '--method',
        'DELETE',
        `repos/${repository}/issues/comments/${id}`,
      ],
      bounded
    );
  }
};

/** Edits the summary comment in place, or creates it on the first run. */
export const upsertSummaryComment = (
  context: PublishContext,
  repository: string,
  body: string
): void => {
  const {auditFolder, effects, pr, root} = context;
  const bodyFile = path.join(auditFolder, 'pr-comment.md');

  effects.writeFile(bodyFile, body);

  const found = succeeded(
    'looking up the summary comment',
    runBounded(context, COMMENT_LOOKUP_TIMEOUT_SECONDS, [
      'gh',
      'api',
      `repos/${repository}/issues/${pr}/comments`,
      '--paginate',
      '--jq',
      `.[] | select((.body // "") | startswith("${SUMMARY_MARKER}")) | .id`,
    ])
  );
  const existing = found.stdout.trim().split('\n', 1)[0] ?? '';
  // -F reads the body from the file behind @; -f would post the path itself.
  const write =
    existing === '' ?
      ['api', '--method', 'POST', `repos/${repository}/issues/${pr}/comments`]
    : [
        'api',
        '--method',
        'PATCH',
        `repos/${repository}/issues/comments/${existing}`,
      ];
  succeeded(
    'posting the summary comment',
    // One gh call with no grandchild, so the spawn's own deadline bounds it.
    effects.run('gh', [...write, '-F', `body=@${bodyFile}`], {
      cwd: root,
      timeoutSeconds: GH_TIMEOUT_SECONDS,
    })
  );
};
