/**
 * The pull request's draft state around the run's own pushes. CI that skips
 * drafts, such as a paid visual test build, would run again on every push to a
 * ready pull request, and a clean verdict marks a draft ready.
 */
import type {AuditState, FlowContext, RecordVerdict} from './state.js';
import {logEvent} from './state.js';
import {GH_TIMEOUT_SECONDS} from './step-helpers.js';

/**
 * Converts a ready pull request to draft before the run's first push. A state
 * that cannot be read or changed is reported, and the run goes on.
 */
export const draftBeforePush = (context: FlowContext): void => {
  const {effects, pr, root, state} = context;

  if (state.draft !== undefined) return;

  const gh = (...args: string[]) =>
    effects.run('gh', ['pr', ...args], {
      cwd: root,
      timeoutSeconds: GH_TIMEOUT_SECONDS,
    });
  const read = gh('view', String(pr), '--json', 'isDraft', '--jq', '.isDraft');

  if (read.exitCode === 0 && read.stdout.trim() === 'true') {
    state.draft = 'unchanged';

    return;
  }

  const converted =
    read.exitCode === 0 ? gh('ready', String(pr), '--undo') : read;

  state.draft = converted.exitCode === 0 ? 'converted' : 'unchanged';
  logEvent(context, {
    kind: 'draft',
    state: state.draft,
    stderr: converted.stderr.trim().slice(-300),
  });
  process.stderr.write(
    state.draft === 'converted' ?
      `gaia audit: converted pull request ${pr} to draft, so CI that skips drafts does not run on each push of the audit; a clean verdict marks it ready again\n`
    : `gaia audit: could not convert pull request ${pr} to draft, so CI that skips drafts may run on each push of the audit\n`
  );
};

/** What a run that stops without a clean verdict says of a pull request it converted. */
export const draftLine = (
  {draft}: Pick<AuditState, 'draft'>,
  verdict: 'publish-failed' | RecordVerdict
): string | undefined => {
  if (draft !== 'converted' || verdict === 'clean') return undefined;

  // Publishing can fail after `gh pr ready` took effect.
  return verdict === 'publish-failed' ?
      'the pull request may still be a draft: the audit converted it before its first push, and publishing the verdict failed; check on GitHub whether it is now a draft or marked ready'
    : 'the pull request is now a draft: the audit converted it before its first push, and a clean verdict marks it ready again';
};
