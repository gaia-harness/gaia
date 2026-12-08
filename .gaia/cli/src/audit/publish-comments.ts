/** The audit's summary comment, edited in place under its marker. */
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
