/**
 * The last question before the run parks on a security finding: whether the
 * merge base already has the behavior. One that is proven to be there is
 * recorded for a person, since parking this pull request makes nothing safer.
 */
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {sandboxRunner} from './check-sandbox.js';
import type {CheckRunner} from './check-sandbox.js';
import {isProtectedCritical} from './leftover-settle.js';
import {hunksBetween, isLineRemoved, shiftedLine} from './line-shift.js';
import {provePreexisting} from './preexisting-check.js';
import {isFlagged} from './run-security.js';
import {sameDefectOrigin} from './same-defect.js';
import {isRecordedPreexisting, siteKey} from './security-record.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, severities} from './state.js';
import {git} from './step-helpers.js';

/**
 * A sibling the fixer reported carries its origin's flag even when the origin
 * is held as security only for its file, so its mark counts only when the
 * origin's own reviewer flagged it. An origin that cannot be found counts as
 * not flagged.
 */
const isFlaggedByReviewer = (
  findings: readonly Finding[],
  finding: Finding
): boolean => {
  if (finding.source !== 'sibling') return true;

  const id = sameDefectOrigin(finding.summary);
  const origin = findings.find((entry) => entry.id === id);

  return (
    origin !== undefined &&
    isFlagged(origin) &&
    isFlaggedByReviewer(findings, origin)
  );
};

// The line `recorded` cites as the commit `to` counts it; undefined when it is
// gone there or git cannot say.
const lineAt = (
  context: FlowContext,
  {line, raisedAt: from, trackedFile: file}: Finding,
  to: string | undefined
): number | undefined => {
  if (from === to) return line;

  if (
    file === undefined ||
    from === undefined ||
    line === undefined ||
    to === undefined
  ) {
    return undefined;
  }

  const hunks = hunksBetween(context, {file, from, to});

  return hunks === undefined || isLineRemoved(line, hunks) ?
      undefined
    : shiftedLine(line, hunks);
};

// `siteKey`, only for a finding that cites its tracked file exactly. Any other
// spelling can stand for two files, since a real top-level `a/` or `b/` is cut as
// a diff's. An `isUnlisted` finding has no key: a listing failed, so its tracked
// file may come from a list that lacks a file a fix commit added.
const trackedSiteKey = ({file, isUnlisted, trackedFile, ...cited}: Finding) =>
  siteKey({
    ...cited,
    file: isUnlisted !== true && file === trackedFile ? file : '',
  });

// Whether the file has the line a finding cites, at the commit it was raised in.
// Two that cite one past the end, or a file the commit does not have, name no
// place.
const isLineThere = (
  context: FlowContext,
  {file, line, raisedAt}: Finding
): boolean => {
  if (line === undefined || raisedAt === undefined) return false;

  const blob = git(context, 'cat-file', 'blob', `${raisedAt}:${file}`);

  if (blob.exitCode !== 0) return false;

  const lines = blob.stdout.split('\n');

  // The text after the last line break is a line only when there is some.
  return line <= (lines.at(-1) === '' ? lines.length - 1 : lines.length);
};

// Whether the two are proven to cite one place and state one problem. A line
// that moved with its file's text is there on both sides when it is on the new.
const isSameSite = (
  context: FlowContext,
  recorded: Finding,
  raised: Finding
): boolean => {
  const {raisedAt} = raised;
  const site = trackedSiteKey(raised);

  return (
    site !== undefined &&
    site ===
      trackedSiteKey({
        ...recorded,
        line: lineAt(context, recorded, raisedAt),
        raisedAt,
      }) &&
    isLineThere(context, raised)
  );
};

/**
 * Drops from the run each of `found` that raises again a security finding
 * already recorded as on the merge base (reviews are never told of those), so
 * one problem is checked, fixed and counted once. It must be proven to cite the
 * same file and line, and state the same problem: any other, one that names no
 * line or problem included, stays its own finding and parks unless it is proven
 * too. The recorded one takes the higher severity of the two. Returns whether a
 * finding is still held, for the caller's own lists.
 */
export const dropRecordedReRaised = (
  context: FlowContext,
  found: readonly Finding[]
): ((finding: Finding) => boolean) => {
  const recorded = context.state.findings.filter(
    (entry) => isRecordedPreexisting(entry) && !found.includes(entry)
  );
  const dropped = new Set(
    found.filter((raised) => {
      if (!isFlagged(raised)) return false;

      const prior = recorded.find((entry) =>
        isSameSite(context, entry, raised)
      );

      if (prior === undefined) return false;

      prior.notes.push(`raised again as ${raised.id}`);

      if (
        severities.indexOf(raised.severity) < severities.indexOf(prior.severity)
      ) {
        prior.severity = raised.severity;
      }

      return true;
    })
  );
  const isKept = (finding: Finding): boolean => !dropped.has(finding);

  context.state.findings = context.state.findings.filter(isKept);

  return isKept;
};

/**
 * Whether the run would park on `finding` only because nothing fixed it. A
 * failing security test parks for what this run's own fix did, and a
 * requirement conflict for a decision a person owes. A finding marked security
 * only for its file or its words is not one its reviewer called a security
 * problem. One whose abandoned fix discarded a failing security test keeps the
 * run from ending clean whatever is proven, and the park on that test alone
 * offers nothing to accept, so the finding stays for a park to name.
 */
const isUnfixedPark = (context: FlowContext, finding: Finding): boolean => {
  if (
    !isFlagged(finding) ||
    !isFlaggedByReviewer(context.state.findings, finding) ||
    !isCriticalOrMajor(finding) ||
    // The check proves one behavior, and a joined entry holds two.
    finding.isJoined === true ||
    finding.challenger === 'requirement-conflict' ||
    finding.discardedTestTargets !== undefined ||
    context.state.findings.some(({discardedTestTargets}) =>
      discardedTestTargets?.includes(finding.id)
    ) ||
    finding.source.startsWith('security-test-')
  ) {
    return false;
  }

  return (
    finding.outcome === 'open' ||
    isProtectedCritical(finding) ||
    (finding.outcome === 'scope-exceeded' &&
      !isAcceptedFinding(settlingAccepts(context.state), finding))
  );
};

/**
 * Records each of `findings` that is an unfixed security finding the merge base
 * is proven to have already, and returns the others. Call it with what the run
 * is about to park on, right before that park: each proof costs a model call.
 */
export const recordPreexisting = async (
  context: FlowContext,
  findings: readonly Finding[],
  runner: CheckRunner = sandboxRunner
): Promise<Finding[]> => {
  const others: Finding[] = [];

  for (const finding of findings) {
    const proof =
      isUnfixedPark(context, finding) ?
        // eslint-disable-next-line no-await-in-loop -- one check at a time: the sandboxed scripts are timed, and running together would slow each other
        await provePreexisting(context, finding, runner)
      : undefined;

    if (proof === undefined) {
      others.push(finding);
    } else {
      finding.outcome = 'recorded';
      finding.preexisting = proof;
    }
  }

  return others;
};
