/** What is said of the changed story files whose tests the merge gate cannot read. */
import {comparableFile, runSecuritySet} from './run-security.js';
import type {AuditState, Finding} from './state.js';
import {UNREAD_TEST_SOURCE} from './state.js';
import type {UnreadTest} from './worthiness-route.js';

const REWRITE =
  'Rewrite the story in a shape the extractor reads: `wiki/decisions/Stories as Tests.md`, and the refusal list in the header of `.gaia/scripts/test-signals/extract-story-signals.mjs`.';

// `gaia migrate-csf4` converts every story in the project, which is past what
// one finding's repair may change.
const CONVERT =
  'Convert this one file by hand to the CSF Next format (`preview.meta({...})`, `meta.story({...})`): `wiki/decisions/Stories as Tests.md`. Do not run `gaia migrate-csf4`, which converts every story in the project.';

/** The failure scenario of an unread story's finding. */
export const unreadScenario = ({isOldFormat, reason}: UnreadTest): string =>
  `${reason}. The merge gate cannot check this file's tests, so it refuses the merge. ${isOldFormat ? CONVERT : REWRITE} Keep what the story shows and what its tests assert.`;

export const REFUSED = 'the merge gate would refuse this pull request';

/**
 * The published reason of a park on the files the last route could not read,
 * each with why; undefined when it read them all. A file a security finding
 * covers is only counted.
 */
export const unreadReason = ({
  findings,
  unreadTests = [],
}: Pick<AuditState, 'findings' | 'unreadTests'>): string | undefined => {
  if (unreadTests.length === 0) return undefined;

  const security = runSecuritySet(findings);
  const shown = unreadTests.filter(
    ({file}) =>
      !security.isEveryFile && !security.files.has(comparableFile(file))
  );
  const hidden = unreadTests.length - shown.length;

  return [
    `${REFUSED}: it cannot read the tests of ${unreadTests.length} changed story file${unreadTests.length === 1 ? '' : 's'}`,
    ...shown.map(({file, reason}) =>
      reason.includes(file) ? reason : `${file}: ${reason}`
    ),
    ...(hidden > 0 ? [`${hidden} recorded locally`] : []),
  ].join('; ');
};

/** `reason`, with why the files cannot be read when `parkedOn` holds an unread story's finding. */
export const withUnreadReason = (
  state: Pick<AuditState, 'findings' | 'unreadTests'>,
  parkedOn: readonly Finding[],
  reason: string
): string => {
  const unread =
    parkedOn.some(({source}) => source === UNREAD_TEST_SOURCE) ?
      unreadReason(state)
    : undefined;

  return unread === undefined ? reason : `${reason}; ${unread}`;
};
