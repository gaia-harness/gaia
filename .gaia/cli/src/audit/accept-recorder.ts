/** Whether a branch changes the code that records a person's accept. */
import type {Effects} from './effects.js';

// What makes an accept trustworthy: the hook that writes it, the guard that
// keeps Claude from scheduling the line, every library either loads and the
// settings that register them. All run from the audited branch's own tree.
// subset of .gaia/scripts/audit-fix-verify-state-lib.sh#ENFORCEMENT_PATHS
const PROTECTED_RECORDER_PATHS = [
  '.claude/hooks/audit-loop-grant.sh',
  '.claude/hooks/block-scheduled-audit-line.sh',
  '.claude/hooks/lib/audit-park-accept.sh',
  '.claude/hooks/lib/jq-availability.sh',
  '.claude/settings.json',
  '.gaia/scripts/audit-key-lib.sh',
  '.gaia/scripts/audit-loop-state-lib.sh',
  '.gaia/scripts/audit-triage-lib.sh',
  '.gaia/scripts/branch-authorship-lib.sh',
  '.gaia/scripts/branch-name-lib.sh',
  '.gaia/scripts/context-checkpoint-lib.sh',
  '.gaia/scripts/exclusive-lock-lib.sh',
  '.gaia/scripts/main-root-lib.sh',
  '.gaia/scripts/session-id-lib.sh',
];
// The web app's settings register the hook too, for a session launched there.
const RECORDER_PATHS = [
  ...PROTECTED_RECORDER_PATHS,
  'apps/web/.claude/settings.json',
];

// A stuck git (a held lock, a hung fsmonitor) must not hang the audit.
const RECORDER_DIFF_TIMEOUT_SECONDS = 120;

/**
 * Whether `head` changes what records an accept since the merge base. A
 * branch's own recorder is code under review, so none of the pull request's
 * accepts counts then; a diff that cannot be read counts as changed. An edit
 * that is never committed is not seen.
 */
export const isRecorderChanged = (
  {
    base,
    effects,
    root,
  }: {base: string; effects: Pick<Effects, 'run'>; root: string},
  head: string
): boolean =>
  effects.run(
    'git',
    [
      '-C',
      root,
      'diff',
      '--quiet',
      '--no-renames',
      base,
      head,
      '--',
      ...RECORDER_PATHS,
    ],
    {timeoutSeconds: RECORDER_DIFF_TIMEOUT_SECONDS}
  ).exitCode !== 0;
