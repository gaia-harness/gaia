/** The audit's two PR comments, each edited in place under its marker. */
import path from 'node:path';
import {GH_TIMEOUT_SECONDS} from './build-cost.js';
import {SUMMARY_MARKER} from './comment.js';
import {runBounded} from './gate.js';
import type {PublishContext} from './publish.js';
import {succeeded} from './step-helpers.js';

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

/** Edits the comment `marker` starts in place, or creates it. */
export const upsertMarkedComment = (
  context: PublishContext,
  repository: string,
  comment: {
    body: string;
    file: string;
    marker: string;
    name: 'park' | 'summary';
  }
): void => {
  const {auditFolder, effects, pr, root} = context;
  const {body, file, marker, name} = comment;
  const bodyFile = path.join(auditFolder, file);

  effects.writeFile(bodyFile, body);

  const found = succeeded(
    `looking up the ${name} comment`,
    runBounded(context, COMMENT_LOOKUP_TIMEOUT_SECONDS, [
      'gh',
      'api',
      `repos/${repository}/issues/${pr}/comments`,
      '--paginate',
      '--jq',
      `.[] | select((.body // "") | startswith("${marker}")) | .id`,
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
    `posting the ${name} comment`,
    // One gh call with no grandchild, so the spawn's own deadline bounds it.
    effects.run('gh', [...write, '-F', `body=@${bodyFile}`], {
      cwd: root,
      timeoutSeconds: GH_TIMEOUT_SECONDS,
    })
  );
};

/** Edits the summary comment in place, or creates it on the first run. */
export const upsertSummaryComment = (
  context: PublishContext,
  repository: string,
  body: string
): void => {
  upsertMarkedComment(context, repository, {
    body,
    file: 'pr-comment.md',
    marker: SUMMARY_MARKER,
    name: 'summary',
  });
};
