/**
 * The changed story files whose tests the merge gate could not read. No test in
 * such a file can be judged and the gate refuses the merge, so each is a finding
 * a fix rewrites, and a run that ends with one left parks: no person's accept
 * makes a file readable.
 */
import path from 'node:path';
import {AuditStop} from './audit-stop.js';
import {findingClass} from './fix-entry.js';
import {readResult} from './fix-session.js';
import type {FixSession} from './fix-session.js';
import {addFindings} from './review.js';
import {withholdsNames} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {UNREAD_TEST_SOURCE} from './state.js';
import {REFUSED, unreadReason, unreadScenario} from './unread-reason.js';
import type {UnreadTest} from './worthiness-route.js';
import {routeFirst, routeOnce} from './worthiness.js';
import type {RouteContext} from './worthiness.js';

const raise = (context: FlowContext, unread: UnreadTest): Finding[] => {
  const added = addFindings(context, UNREAD_TEST_SOURCE, [
    {
      failure_scenario: unreadScenario(unread),
      file: unread.file,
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

// The step's output can name a file a security finding covers.
const parkOnFailedRoute = ({
  auditFolder,
  state,
}: Pick<RouteContext, 'auditFolder' | 'state'>): never => {
  const failure =
    withholdsNames(state) ?
      `The step's output is in ${path.join(auditFolder, 'events.jsonl')}.`
    : (state.routeFailure ?? '');

  throw new AuditStop(
    'parked',
    `${REFUSED}: the changed tests could not be listed. ${failure}`.trim()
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
 * parks when one of their files still cannot be read.
 */
export const requireReadTests = (context: RouteContext): void => {
  if (routeOnce(context) === undefined) parkOnFailedRoute(context);

  const reason = unreadReason(context.state);

  if (reason !== undefined) throw new AuditStop('parked', reason);
};
