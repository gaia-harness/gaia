import path from 'node:path';
import type {StoppingFinding} from './accept.js';
import {scanMachineLocal, scrubForGitHubChecked} from './comment.js';
import {renderParkComment} from './park-comment.js';
import type {PublishContext} from './publish.js';
import {appendEvent} from './state.js';

/**
 * The park script's comment flags, and whether it will post the park comment
 * the driver renders: unattended it does, interactive none is posted. It
 * refuses a body its machine-local reference scan flags, so a body that scan
 * flags, or could not check, is not handed over: the summary comment then
 * carries the park's steps.
 */
export const parkCommentArguments = (
  context: PublishContext,
  parkScript: string,
  park: {
    head: string;
    isAcceptUnavailable?: boolean;
    isUnattended: boolean;
    reason: string;
    /** From `reasonBesideRows`. */
    reasonBeside?: readonly string[];
    /** From `rerunFlag`, so the comment's rerun takes the same audit. */
    rerunFlag?: string;
    stopping: readonly StoppingFinding[];
  }
): {flags: string[]; isParkCommentRendered: boolean} => {
  const {auditFolder, effects, pr} = context;
  const unrendered = {flags: ['--no-comment'], isParkCommentRendered: false};

  // The script comes from the merge base, and one that predates these flags
  // refuses them: it takes the detail alone and writes its own comment, which
  // carries no accept line.
  if (effects.readFile(parkScript)?.includes('--no-comment') === false) {
    return {flags: [], isParkCommentRendered: false};
  }

  if (!park.isUnattended) return unrendered;

  const bodyFile = path.join(auditFolder, 'park-comment.md');
  const {isWithheld, text: body} = scrubForGitHubChecked(
    context,
    renderParkComment(
      {pr, time: effects.now()},
      {
        findings: park.stopping,
        head: park.head,
        isAcceptUnavailable: park.isAcceptUnavailable,
        reason: park.reason,
        reasonBeside: park.reasonBeside,
        rerunFlag: park.rerunFlag,
      }
    )
  );

  if (isWithheld) {
    appendEvent(effects, auditFolder, {
      kind: 'park-comment-dropped',
      reason: 'withheld by the scrub',
    });

    return unrendered;
  }

  const scan = scanMachineLocal(context, body);

  if (scan.exitCode !== 0) {
    appendEvent(effects, auditFolder, {
      exitCode: scan.exitCode,
      kind: 'park-comment-dropped',
    });

    return unrendered;
  }

  effects.writeFile(bodyFile, body);

  return {flags: ['--body-file', bodyFile], isParkCommentRendered: true};
};
