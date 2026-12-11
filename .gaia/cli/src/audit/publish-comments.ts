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

// How a `question` park comment opened under that shared marker, before it had
// its own. One may still be unanswered, so it is never edited or deleted;
// publish-order.test.ts holds this equal to the script's copy too.
export const EARLIER_QUESTION_HEADLINE =
  '**Parked: a question only a human can answer.**';

// The login `gh` posts as, or undefined when it cannot be named (a GitHub App
// token). Anyone can post a comment opening with a marker, so only this
// account's own is ever edited or deleted.
const accountLogin = (context: PublishContext): string | undefined => {
  const account = context.effects.run('gh', ['api', 'user', '--jq', '.login'], {
    cwd: context.root,
    timeoutSeconds: GH_TIMEOUT_SECONDS,
  });
  const login = account.stdout.trim();

  return account.exitCode === 0 && /^[\w-]+(?:\[bot\])?$/.test(login) ?
      login
    : undefined;
};

// `except` is a body opening that is left out although it carries the marker.
const ownMarkerFilter = (
  login: string,
  marker: string,
  except?: string
): string => {
  const exclusion =
    except === undefined ? '' : (
      ` and ((.body // "") | startswith(${JSON.stringify(except)}) | not)`
    );

  return `.[] | select(.user.login == "${login}" and ((.body // "") | startswith("${marker}"))${exclusion}) | .id`;
};

/**
 * Deletes this account's park comments on the PR, an earlier question park's
 * apart. Never fails the publish: a stale comment left behind is not worth
 * losing a verdict over.
 */
export const removeParkComment = (
  context: PublishContext,
  repository: string
): void => {
  const {effects, pr, root} = context;
  const bounded = {cwd: root, timeoutSeconds: GH_TIMEOUT_SECONDS};
  const login = accountLogin(context);

  if (login === undefined) return;

  const found = runBounded(context, COMMENT_LOOKUP_TIMEOUT_SECONDS, [
    'gh',
    'api',
    `repos/${repository}/issues/${pr}/comments`,
    '--paginate',
    '--jq',
    ownMarkerFilter(
      login,
      PARK_COMMENT_MARKER,
      `${PARK_COMMENT_MARKER}\n${EARLIER_QUESTION_HEADLINE}`
    ),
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

const writeSummaryComment = (
  context: PublishContext,
  target: {body: string; isEditOnly: boolean; repository: string}
): void => {
  const {body, isEditOnly, repository} = target;
  const {auditFolder, effects, pr, root} = context;
  const bodyFile = path.join(auditFolder, 'pr-comment.md');

  const login = accountLogin(context);
  const found =
    login === undefined ? undefined : (
      succeeded(
        'looking up the summary comment',
        runBounded(context, COMMENT_LOOKUP_TIMEOUT_SECONDS, [
          'gh',
          'api',
          `repos/${repository}/issues/${pr}/comments`,
          '--paginate',
          '--jq',
          ownMarkerFilter(login, SUMMARY_MARKER),
        ])
      )
    );
  const existing = found?.stdout.trim().split('\n', 1)[0] ?? '';

  if (isEditOnly && existing === '') return;

  // Written once a post will be attempted, so an edit-only run with no
  // comment to edit leaves no body file.
  effects.writeFile(bodyFile, body);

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

/**
 * Edits this account's summary comment in place, or creates one when there is
 * none, or when the account cannot be named.
 */
export const upsertSummaryComment = (
  context: PublishContext,
  repository: string,
  body: string
): void => {
  writeSummaryComment(context, {body, isEditOnly: false, repository});
};

/**
 * Edits this account's summary comment and posts nothing new: a repost that
 * finds no comment of its own leaves the PR as it is.
 */
export const editSummaryComment = (
  context: PublishContext,
  repository: string,
  body: string
): void => {
  writeSummaryComment(context, {body, isEditOnly: true, repository});
};
