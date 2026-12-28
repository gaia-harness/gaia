/** The text of a run's summary as GitHub gets it, and the copy the audit folder keeps. */
import path from 'node:path';
import {fittedBody} from './comment-fit.js';
import type {AuditSummary} from './comment.js';
import {renderComment, scrubForGitHubChecked} from './comment.js';
import type {PublishContext} from './publish.js';
import {withCommentLinks} from './row-links.js';
import type {CommentOf} from './row-links.js';

/**
 * The summary, checked for machine-local references and held to GitHub's size
 * limit. The folder keeps what is posted, and the whole text beside it when
 * details were left out. Throws when no cut makes it fit.
 */
export const summaryBody = (
  context: PublishContext,
  summary: AuditSummary,
  {commentOf, steps}: {commentOf: CommentOf; steps: readonly string[]}
): {isWithheld: boolean; text: string} => {
  const {auditFolder, effects, pr} = context;
  let whole = '';
  const fitted = fittedBody((cut) => {
    const checked = scrubForGitHubChecked(
      {...context, isUnattended: summary.isUnattended},
      renderComment(
        {
          ...summary,
          ...(summary.links !== undefined && {
            links: {...withCommentLinks(summary.links, pr, commentOf), cut},
          }),
        },
        steps
      )
    );

    if (cut === 'none') whole = checked.text;

    return checked;
  });

  if (fitted?.cut !== 'none') {
    effects.writeFile(path.join(auditFolder, 'pr-comment-full.md'), whole);
  }

  if (fitted === undefined) {
    throw new Error('the audit summary is over the size limit of GitHub');
  }

  effects.writeFile(path.join(auditFolder, 'pr-comment.md'), fitted.body.text);

  return fitted.body;
};
