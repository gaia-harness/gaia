/**
 * The changed story files whose tests the merge gate could not read. No test in
 * such a file can be judged and the gate refuses the merge, so each is a finding
 * a fix rewrites, and a run that ends with one left parks: no person's accept
 * makes a file readable.
 */
import {AuditStop} from './audit-stop.js';
import {findingClass} from './fix-entry.js';
import {readResult} from './fix-session.js';
import type {FixSession} from './fix-session.js';
import {addFindings} from './review.js';
import {comparableFile, runSecuritySet} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {UNREAD_TEST_SOURCE} from './state.js';
import type {UnreadTest} from './worthiness-route.js';
import {routeFirst, routeOnce} from './worthiness.js';
import type {RouteContext} from './worthiness.js';

const REWRITE =
  'Rewrite the story in a shape the extractor reads: `wiki/decisions/Stories as Tests.md`, and the refusal list in the header of `.gaia/scripts/test-signals/extract-story-signals.mjs`.';

// `gaia migrate-csf4` converts every story in the project, which is past what
// one finding's repair may change.
const CONVERT =
  'Convert this one file by hand to the CSF Next format (`preview.meta({...})`, `meta.story({...})`): `wiki/decisions/Stories as Tests.md`. Do not run `gaia migrate-csf4`, which converts every story in the project.';

const raise = (
  context: FlowContext,
  {file, isOldFormat, reason}: UnreadTest
): Finding[] => {
  const added = addFindings(context, UNREAD_TEST_SOURCE, [
    {
      failure_scenario: `${reason}. The merge gate cannot check this file's tests, so it refuses the merge. ${isOldFormat ? CONVERT : REWRITE} Keep what the story shows and what its tests assert.`,
      file,
      severity: 'Major',
      summary: 'the tests in this story file cannot be read',
    },
  ]);

  for (const finding of added) {
    finding.challenger = 'stands';
    finding.challengerText =
      'a story file the merge gate cannot read is not challenged';
  }

  return added;
};

/**
 * The open findings of the files the last route could not read, one for each,
 * for the first fix round to take. One an earlier flow of this run raised is
 * reused.
 */
export const unreadTestFindings = (context: FlowContext): Finding[] =>
  (context.state.unreadTests ?? [])
    .flatMap((unread) => {
      const raised = context.state.findings.find(
        ({file, source}) =>
          source === UNREAD_TEST_SOURCE && file === unread.file
      );

      return raised === undefined ? raise(context, unread) : [raised];
    })
    .filter(({outcome}) => outcome === 'open');

/**
 * Keeps the stories the fixer reports fixed for the fix gate, which checks each
 * even when the fix changed only a file it imports. One reported otherwise is
 * not checked: it would fail the gate for every other finding's fix.
 */
export const noteClaimedStories = (
  session: FixSession,
  targets: readonly Finding[]
): void => {
  const claimed = new Set(
    (readResult(session)?.entries ?? [])
      .filter((entry) => entry.disposition === 'fixed')
      .map((entry) => entry.findingClass)
  );

  session.context.state.storiesClaimedFixed = targets
    .filter(
      (finding) =>
        finding.source === UNREAD_TEST_SOURCE &&
        claimed.has(findingClass(finding))
    )
    .map((finding) => finding.file);
};

const REFUSED = 'the merge gate would refuse this pull request';

const parkOnFailedRoute = ({state}: Pick<RouteContext, 'state'>): never => {
  throw new AuditStop(
    'parked',
    `${REFUSED}: the changed tests could not be listed. ${state.routeFailure ?? ''}`.trim()
  );
};

/**
 * The run's first route, before any model call is paid for: it parks when the
 * changed tests cannot be listed at all. `reviewWithTestJudge` reads what it
 * keeps.
 */
export const routeBeforeCalls = (context: RouteContext): void => {
  context.state.firstRoute = routeFirst(context);

  if (context.state.firstRoute === undefined) parkOnFailedRoute(context);
};

/**
 * The end of any audit: routes the changed tests again, with no model call, and
 * parks when one of their files still cannot be read. A file a security finding
 * covers is only counted.
 */
export const requireReadTests = (context: RouteContext): void => {
  if (routeOnce(context) === undefined) parkOnFailedRoute(context);

  const {findings, unreadTests = []} = context.state;

  if (unreadTests.length === 0) return;

  const security = runSecuritySet(findings);
  const shown = unreadTests.filter(
    ({file}) =>
      !security.isEveryFile && !security.files.has(comparableFile(file))
  );
  const hidden = unreadTests.length - shown.length;

  throw new AuditStop(
    'parked',
    [
      `${REFUSED}: it cannot read the tests of ${unreadTests.length} changed story file${unreadTests.length === 1 ? '' : 's'}`,
      ...shown.map(({file, reason}) =>
        reason.includes(file) ? reason : `${file}: ${reason}`
      ),
      ...(hidden > 0 ? [`${hidden} recorded locally`] : []),
    ].join('; ')
  );
};
