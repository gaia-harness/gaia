/**
 * The same defect in code the pull request did not change: recorded for
 * follow-up, never fixed in the run.
 */
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {AUDIT_COMMIT_PATTERN} from './fix-commit.js';
import {findingClass} from './fix-entry.js';
import type {FixSession} from './fix-session.js';
import {readResult} from './fix-session.js';
import {isCarried} from './re-report.js';
import {repoRelative} from './repo-relative.js';
import {addFindings} from './review.js';
import {isHeldAsSecurity} from './run-security.js';
import {
  sameDefectOrigin,
  sameDefectPrefix,
  staleReferenceOrigin,
  staleReferenceSummary,
} from './same-defect.js';
import type {Finding, FlowContext} from './state.js';
import {SUITE_SOURCE} from './state.js';
import {git} from './step-helpers.js';

/**
 * The files the pull request changes, without the fix commits of this or an
 * earlier audit run, so one run's fixes never widen the next one's scope;
 * undefined when git cannot list them.
 */
export const changedByBranch = (
  context: FlowContext
): ReadonlySet<string> | undefined => {
  const diff = git(
    context,
    ...gitZArgs('diff', [
      '--name-only',
      '--no-renames',
      `${context.base}...${context.preAuditHead}`,
    ])
  );
  // A merge lists only the files that differ from all of its parents.
  const authored = git(
    context,
    ...gitZArgs('log', [
      '--format=',
      '--name-only',
      '--no-renames',
      '--diff-merges=dense-combined',
      '--invert-grep',
      '--extended-regexp',
      `--grep=${AUDIT_COMMIT_PATTERN}`,
      `${context.base}..${context.preAuditHead}`,
    ])
  );

  if (diff.exitCode !== 0 || authored.exitCode !== 0) return undefined;

  const byAuthors = new Set(splitZStream(authored.stdout));

  return new Set(
    splitZStream(diff.stdout).filter((file) => byAuthors.has(file))
  );
};

/**
 * The paths the run's own committed fixes changed; undefined when git cannot
 * list them.
 */
export const changedByFixes = (context: FlowContext): string[] | undefined => {
  const diffs = context.state.fixes
    .filter((record) => record.isCommitted)
    .map(({after, before}) =>
      git(
        context,
        ...gitZArgs('diff', [
          '--name-only',
          '--no-renames',
          `${before}..${after}`,
        ])
      )
    );

  return diffs.every((diff) => diff.exitCode === 0) ?
      diffs.flatMap((diff) => splitZStream(diff.stdout))
    : undefined;
};

/**
 * `findings` without the siblings a fix of this run reported.
 * One an earlier run carried is this run's to fix when the pull request
 * changes its file (`recordUnchangedSiblings`).
 */
export const withoutReportedSiblings = (
  context: FlowContext,
  findings: readonly Finding[]
): Finding[] =>
  findings.filter(
    (finding) => finding.source !== 'sibling' || isCarried(context, finding)
  );

/**
 * The open siblings among `findings` in a file the pull request did not change,
 * less those a fix takes for the requirement they break. With no listing of its
 * files, none is known to be outside its own code.
 */
export const unchangedSiblings = (
  context: FlowContext,
  findings: readonly Finding[]
): Finding[] => {
  const siblings = findings.filter(
    (finding) =>
      finding.outcome === 'open' &&
      finding.admittedAs === undefined &&
      (finding.isSibling === true || finding.source === 'sibling')
  );
  const changed = siblings.length === 0 ? undefined : changedByBranch(context);

  return changed === undefined ?
      []
    : siblings.filter(
        (finding) => !changed.has(finding.trackedFile ?? finding.file)
      );
};

/**
 * Records an open sibling, marked by a review or reported by a fixer of this or
 * an earlier run, in a file the pull request did not change: the run leaves
 * that file alone.
 */
export const recordUnchangedSiblings = (
  context: FlowContext,
  findings: readonly Finding[]
): void => {
  for (const finding of unchangedSiblings(context, findings)) {
    finding.outcome = 'recorded';
    finding.notes.push(
      'the same defect in code the pull request did not change: recorded, not fixed in the run'
    );
  }
};

/** The id of the finding a sibling's or stale reference's summary names, if it names one. */
export const originIdOf = (summary: string): string | undefined =>
  sameDefectOrigin(summary) ?? staleReferenceOrigin(summary);

// A stale line carries none of the origin's defect, so it takes its own wording
// and the lowest severity. It stays a security finding when the origin is one:
// the path alone can point at the hole.
const staleReference = (origin: Finding, file: string, security: boolean) => {
  const summary = staleReferenceSummary(origin.id);

  return {
    prefix: summary,
    raw: {
      failure_scenario: `it names what the fix for ${origin.id} changed, and was left unedited outside that finding's scope budget`,
      file,
      security,
      severity: 'Minor',
      summary,
    },
  };
};

const sameDefect = (origin: Finding, file: string, security: boolean) => {
  const prefix = sameDefectPrefix(origin.id);

  return {
    prefix,
    raw: {
      failure_scenario: origin.failureScenario,
      file,
      security,
      severity: origin.severity,
      summary: `${prefix} ${origin.summary}`,
    },
  };
};

// One spelling per file, so an absolute or `./` path is the file it names.
export const spelled = (context: FlowContext, file: string): string =>
  file === '' ? '' : path.posix.normalize(repoRelative(context, file));

/**
 * The paths among `changed` that a fix may not edit: a sibling in code the pull
 * request did not change, listed by an entry or already recorded. A target's
 * own file is that finding's to fix. Undefined when a path is such a candidate
 * and git cannot list the pull request's files.
 */
export const editedSiblings = (
  session: FixSession,
  targets: readonly Finding[],
  changed: readonly string[]
): string[] | undefined => {
  const {context} = session;
  const own = new Set(
    targets.flatMap((finding) => [finding.file, finding.trackedFile])
  );
  const siblings = new Set([
    ...(readResult(session)?.entries ?? []).flatMap((entry) =>
      entry.siblings.map((cited) => spelled(context, cited))
    ),
    // A stale reference is no sibling: a later fix may budget its file. A
    // carried one's record marks it as a sibling too.
    ...context.state.findings
      .filter(
        (finding) =>
          finding.outcome === 'recorded' &&
          (finding.isSibling === true || finding.source === 'sibling') &&
          staleReferenceOrigin(finding.summary) === undefined
      )
      .map((finding) => finding.trackedFile ?? finding.file),
  ]);
  const candidates = changed.filter(
    (file) => siblings.has(file) && !own.has(file)
  );

  if (candidates.length === 0) return [];

  const byBranch = changedByBranch(context);

  return byBranch === undefined ? undefined : (
      candidates.filter((file) => !byBranch.has(file))
    );
};

/**
 * Records, for follow-up, each file the fixer reported as left unfixed: one
 * carrying a finding's defect and, once the fix is committed, one holding a
 * line it left stale. A defect reported in a file the pull request changes, or
 * when git cannot list those, is no sibling: it is added open.
 */
export const recordReportedSiblings = (
  session: FixSession,
  targets: readonly Finding[],
  {isCommitted}: {isCommitted: boolean}
): void => {
  const {context, dropped} = session;
  const reported = (readResult(session)?.entries ?? []).flatMap((entry) => {
    const origin = targets.find(
      (finding) => findingClass(finding) === entry.findingClass
    );

    if (origin === undefined) return [];

    // An origin marked only for sharing a security finding's words gives these
    // no flag: a flag holds the whole file, and their words already mark them
    // (`runSecuritySet`).
    const isFlagPassedOn = isHeldAsSecurity(context.state.findings, origin);

    // An abandoned or dropped fix changed nothing, so it left nothing stale.
    const stale =
      (
        isCommitted &&
        origin.outcome !== 'scope-exceeded' &&
        dropped?.findings.includes(origin) !== true
      ) ?
        entry.staleReferences
      : [];

    // A failing suite has no twin elsewhere: a sibling would copy its failure
    // into a finding that outlives the suite's pass.
    const siblings = origin.source === SUITE_SOURCE ? [] : entry.siblings;

    return [
      ...siblings
        .map((cited) => spelled(context, cited))
        .map((file) => ({
          ...sameDefect(origin, file, isFlagPassedOn),
          file,
          isStale: false,
          origin,
        })),
      ...stale
        .map((cited) => spelled(context, cited))
        .map((file) => ({
          ...staleReference(origin, file, isFlagPassedOn),
          file,
          isStale: true,
          origin,
        })),
    ];
  });

  if (reported.length === 0) return;

  const changed = changedByBranch(context);

  for (const {file, isStale, origin, prefix, raw} of reported) {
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
      if (!isStale && (changed === undefined || changed.has(file))) {
        sibling.notes.push(
          'the fixer reported it in code the pull request changes, or git could not list those: left open'
        );
      } else {
        sibling.outcome = 'recorded';
        sibling.notes.push(
          'the fixer reported it: recorded, not fixed in the run'
        );
      }
    }
  }
};
