/**
 * What an abandoned fix leaves on the record once its tree is reset, and the
 * park when only a person can go on.
 */
import {discardHeldOut} from './discarded-test.js';
import type {FixAbandoned} from './fix-abandoned.js';
import {findingClass} from './fix-commit.js';
import {askAboutApprovedWording} from './fix-guards.js';
import {readResult} from './fix-session.js';
import type {FixSession} from './fix-session.js';
import {parkOnScopeExceeded} from './leftover-settle.js';
import {isLoopAuthoredMinor} from './minor-rubric.js';
import {AuditStop} from './model.js';
import type {Finding, FixRecord} from './state.js';
import {logEvent} from './state.js';

// A finding's repair touched a file when it cites it or the fixer's own entry
// says it changed it.
const askedFindings = (
  session: FixSession,
  targets: readonly Finding[],
  {files, lines}: {files: readonly string[]; lines: readonly string[]}
): Finding[] => {
  const entries = readResult(session)?.entries ?? [];

  return askAboutApprovedWording(targets, lines, (finding) =>
    [
      finding.file,
      ...(entries.find((entry) => entry.findingClass === findingClass(finding))
        ?.changedPaths ?? []),
    ].some((file) => files.includes(file))
  );
};

// A security finding's paths stay out of the published park reason.
const unofferedReason = (
  publicDetail: string,
  targets: readonly Finding[]
): string =>
  `a fix would change a path no specialist audit was offered for${
    targets.some((finding) => finding.isSecurity) ?
      ' (recorded locally)'
    : `: ${publicDetail}`
  }`.slice(0, 300);

/**
 * Records `error` against the fix's `targets`. A fix that changed approved
 * wording, went past a finding's scope budget, or changed a path no
 * specialist audit was offered for, parks here: only a person may decide any
 * of them, so no flow goes on past it.
 */
export const settleAbandonedFix = (
  session: FixSession,
  {
    error,
    record,
    targets,
  }: {error: FixAbandoned; record: FixRecord; targets: readonly Finding[]}
): void => {
  const {context} = session;

  // The raw output can name a diverted security finding's files, so it stays
  // in the local event below.
  record.outcome = `not committed: ${error.shownReason}`;

  const asked =
    error.guard?.kind === 'approved-wording' ?
      askedFindings(session, targets, {
        files: error.lostFrom,
        lines: error.guard.lines,
      })
    : [];

  discardHeldOut(session, targets);
  context.state.tests.push(
    `Fix round ${record.round} was abandoned (${error.shownReason}); none of its fixes was committed.`
  );

  for (const finding of targets.filter(
    (candidate) => candidate.outcome === 'open'
  )) {
    // The judge reads notes and publishes its ruling, so the raw output stays
    // in the local event below.
    finding.notes.push(`fix ${record.round} failed: ${error.shownReason}`);
  }

  logEvent(context, {
    kind: 'fix-abandoned',
    round: record.round,
    why: error.message,
  });

  if (error.guard?.kind === 'approved-wording') {
    throw new AuditStop(
      'parked',
      'a fix would change maintainer-approved wording',
      asked
    );
  }

  if (error.guard?.kind === 'fix-budget') {
    const {findingIds: ids, unclaimedIds = []} = error.guard;

    for (const finding of targets.filter((target) => ids.includes(target.id))) {
      // A path no finding claims says nothing about whose fix overran, so the
      // full loop leaves an authored Minor charged only with such paths open,
      // for a later fix round or to park on when none follows, rather than
      // defer it as past its own budget.
      if (
        unclaimedIds.includes(finding.id) &&
        isLoopAuthoredMinor(context, finding)
      ) {
        finding.notes.push(
          `fix ${record.round} changed a path no finding claims: left open to retry`
        );
      } else {
        finding.outcome = 'scope-exceeded';
      }
    }

    parkOnScopeExceeded(targets, error.shownReason);
  }

  if (error.guard?.kind === 'unoffered-machinery') {
    throw new AuditStop(
      'parked',
      unofferedReason(error.guard.publicDetail, targets)
    );
  }
};
