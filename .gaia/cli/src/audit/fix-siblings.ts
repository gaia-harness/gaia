/**
 * The same defect in code the pull request did not change: recorded for
 * follow-up, never fixed in the run.
 */
import {findingClass} from './fix-commit.js';
import type {FixSession} from './fix-session.js';
import {readResult} from './fix-session.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {git} from './step-helpers.js';

/**
 * The files the pull request changes, without the audit's own fix commits;
 * undefined when git cannot list them.
 */
export const changedByBranch = (
  context: FlowContext
): ReadonlySet<string> | undefined => {
  const diff = git(
    context,
    'diff',
    '--name-only',
    '--no-renames',
    `${context.base}...${context.preAuditHead}`
  );

  return diff.exitCode === 0 ?
      new Set(diff.stdout.split('\n').filter(Boolean))
    : undefined;
};

/**
 * Records an open finding the review marked as repeating another's defect in a
 * file the pull request did not change: the run leaves that file alone.
 */
export const recordUnchangedSiblings = (
  context: FlowContext,
  findings: readonly Finding[]
): void => {
  const siblings = findings.filter(
    (finding) => finding.outcome === 'open' && finding.isSibling === true
  );

  if (siblings.length === 0) return;

  // With no listing, no sibling is known to be the pull request's own code.
  const changed = changedByBranch(context);

  for (const finding of siblings.filter(
    (candidate) => !changed?.has(candidate.trackedFile ?? candidate.file)
  )) {
    finding.outcome = 'recorded';
    finding.notes.push(
      'the same defect in code the pull request did not change: recorded, not fixed in the run'
    );
  }
};

/**
 * Records, for follow-up, each file the fixer reported as carrying a finding's
 * defect, one the pull request changes included: the fixer left it unfixed, so
 * dropping it would lose the defect.
 */
export const recordReportedSiblings = (
  session: FixSession,
  targets: readonly Finding[]
): void => {
  const {context} = session;
  const reported = (readResult(session)?.entries ?? []).flatMap((entry) => {
    const origin = targets.find(
      (finding) => findingClass(finding) === entry.findingClass
    );

    return origin === undefined ?
        []
      : entry.siblings.map((file) => ({file, origin}));
  });

  for (const {file, origin} of reported) {
    // Only this origin's own file and record count: another finding on the
    // file is another defect.
    const isKnown =
      file === (origin.trackedFile ?? origin.file) ||
      context.state.findings.some(
        (finding) =>
          finding.file === file &&
          finding.source === 'sibling' &&
          finding.summary.startsWith(`the same defect as ${origin.id}:`)
      );
    const [sibling] =
      isKnown ?
        []
      : addFindings(context, 'sibling', [
          {
            failure_scenario: origin.failureScenario,
            file,
            security: origin.isSecurity,
            severity: origin.severity,
            summary: `the same defect as ${origin.id}: ${origin.summary}`,
          },
        ]);

    if (sibling !== undefined) {
      sibling.outcome = 'recorded';
      sibling.notes.push(
        'the fixer reported it: recorded, not fixed in the run'
      );
    }
  }
};
