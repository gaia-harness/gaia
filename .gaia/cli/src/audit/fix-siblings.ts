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

// A stale line carries none of the origin's defect, so it takes its own wording
// and the lowest severity. It stays a security finding when the origin is one:
// the path alone can point at the hole.
const staleReference = (origin: Finding, file: string) => {
  const summary = `a reference the fix for ${origin.id} left stale`;

  return {
    prefix: summary,
    raw: {
      failure_scenario: `it names what the fix for ${origin.id} changed, and was left unedited outside that finding's scope budget`,
      file,
      security: origin.isSecurity,
      severity: 'Minor',
      summary,
    },
  };
};

const sameDefect = (origin: Finding, file: string) => {
  const prefix = `the same defect as ${origin.id}:`;

  return {
    prefix,
    raw: {
      failure_scenario: origin.failureScenario,
      file,
      security: origin.isSecurity,
      severity: origin.severity,
      summary: `${prefix} ${origin.summary}`,
    },
  };
};

/**
 * Records, for follow-up, each file the fixer reported as left unfixed: one
 * carrying a finding's defect, the pull request's own included, so the defect
 * is not lost, and, once the fix is committed, one holding a line it left
 * stale.
 */
export const recordReportedSiblings = (
  session: FixSession,
  targets: readonly Finding[],
  {isCommitted}: {isCommitted: boolean}
): void => {
  const {context} = session;
  const reported = (readResult(session)?.entries ?? []).flatMap((entry) => {
    const origin = targets.find(
      (finding) => findingClass(finding) === entry.findingClass
    );

    if (origin === undefined) return [];

    // An abandoned fix changed nothing, so it left nothing stale.
    const stale = isCommitted ? entry.staleReferences : [];

    return [
      ...entry.siblings.map((file) => ({
        ...sameDefect(origin, file),
        file,
        origin,
      })),
      ...stale.map((file) => ({
        ...staleReference(origin, file),
        file,
        origin,
      })),
    ];
  });

  for (const {file, origin, prefix, raw} of reported) {
    // Only this origin's own file and record count: another finding on the
    // file is another defect.
    const isKnown =
      file === (origin.trackedFile ?? origin.file) ||
      context.state.findings.some(
        (finding) =>
          finding.file === file &&
          finding.source === 'sibling' &&
          finding.summary.startsWith(prefix)
      );
    const [sibling] = isKnown ? [] : addFindings(context, 'sibling', [raw]);

    if (sibling !== undefined) {
      sibling.outcome = 'recorded';
      sibling.notes.push(
        'the fixer reported it: recorded, not fixed in the run'
      );
    }
  }
};
