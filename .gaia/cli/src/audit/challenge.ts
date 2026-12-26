/**
 * Challengers try to refute each Critical or Major finding against the code
 * and the brief; a dispute settles a fixer's refusal from the brief alone.
 */
import path from 'node:path';
import {AuditStop} from './audit-stop.js';
import {findVerdict, verdictDetail} from './challenge-verdict.js';
import {callChallenger} from './challenger-call.js';
import {
  challengerKeywords,
  requireCitation,
  VERDICT_TEXT_LIMIT,
} from './citation.js';
import {threatModelFile} from './machinery.js';
import {readPrompt} from './model.js';
import type {Finding, FlowContext, Severity} from './state.js';
import {isCriticalOrMajor, logEvent, severities} from './state.js';
import {snapshotTree} from './tree-check.js';

// Bounds the burst of children against the per-minute rate limit; a
// challenger past the cap waits for a free slot.
const MAXIMUM_CONCURRENT_CHALLENGERS = 6;

const NOTE_TEXT_LIMIT = 300;

/** Why a finding stands with no challenger verdict: its call failed twice. */
export const NOT_CHALLENGED_TEXT =
  'not challenged: the challenger call failed twice';

/** Why a fixer's dispute has no brief verdict: its call failed twice. */
const NOT_SETTLED_TEXT = 'not settled: the dispute call failed twice';

const disputeKeywords = [
  'BRIEF-CONTRADICTS',
  'BRIEF-REQUIRES',
  'BRIEF-SILENT',
] as const;

/**
 * A refute with no `file:line` reads as STANDS when `isCitationRequired`.
 * `settleConflicts` rules on the open Critical and Major requirement
 * conflicts and returns the ones that still park.
 */
type ChallengeOptions = {
  isCitationRequired?: boolean;
  settleConflicts: (
    context: FlowContext,
    conflicts: readonly Finding[],
    ruling?: {isRulingAllowed: boolean}
  ) => Promise<Finding[]>;
};

/** A finding id as a file stem under `calls/`. */
export const pathSafe = (id: string): string => id.replaceAll(/[^\w.-]+/g, '-');

/**
 * `base`, or `base-<n>` for the first n whose prompt file is absent: a
 * finding disputed in two fixes must not overwrite its first call's files.
 */
export const freshStep = (context: FlowContext, base: string): string => {
  const isTaken = (step: string): boolean =>
    context.effects.readFile(
      path.join(context.auditFolder, 'calls', `${step}.prompt.txt`)
    ) !== undefined;

  if (!isTaken(base)) return base;

  let attempt = 2;

  while (isTaken(`${base}-${attempt}`)) attempt += 1;

  return `${base}-${attempt}`;
};

// A diverted security finding never reaches the PR by id: labels, step names
// and park reasons name it through these.
export const publicName = (finding: Finding): string =>
  finding.isSecurity ? 'a security finding' : finding.id;

/**
 * The finding's part of a step name or fix label, which reach the PR in an
 * interrupted reason. A security finding takes its position in the local
 * record, unique without being its id. A finding marked security only later
 * keeps its id in an earlier interrupted reason; commit messages never carry a
 * stem (`fix-commit.ts`).
 */
export const publicStem = (context: FlowContext, finding: Finding): string =>
  finding.isSecurity ?
    `security-${context.state.findings.indexOf(finding) + 1}`
  : pathSafe(finding.id);

/** `file:line`, or the file alone when the finding names no line. */
export const findingLocation = (
  finding: Pick<Finding, 'file' | 'line'>
): string =>
  finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;

const severityRank = (severity: Severity): number =>
  severities.indexOf(severity);

/** The first tier the line names below the current one; Minor otherwise. */
const downgradedSeverity = (current: Severity, line: string): Severity => {
  const rest = line.slice('DOWNGRADE'.length);
  const named = [...rest.matchAll(/\b(?:Critical|Major|Minor)\b/gi)]
    .map(([word]) =>
      severities.find((tier) => tier.toLowerCase() === word.toLowerCase())
    )
    .find(
      (tier) => tier !== undefined && severityRank(tier) > severityRank(current)
    );

  return named ?? 'Minor';
};

/**
 * Applies one challenger reply to its finding. A requirement conflict leaves
 * a Critical or Major open for `challengeFindings` to settle.
 */
export const applyChallengerReply = (
  context: FlowContext,
  finding: Finding,
  reply: string
): void => {
  const verdict = findVerdict(reply, challengerKeywords);
  const keyword = verdict?.keyword ?? 'STANDS';
  const whole = verdict?.line ?? 'STANDS (no verdict line)';
  // A conflict's line quotes two whole requirement lines, and the judge's
  // precedence check finds the sides in it, so a cut could drop one. Only
  // `challengerText` keeps it whole; what reaches the PR is cut.
  const line =
    keyword === 'REQUIREMENT-CONFLICT' ? whole : (
      whole.slice(0, VERDICT_TEXT_LIMIT)
    );

  finding.challengerText = line;
  finding.isChallenged = true;

  if (keyword === 'REFUTED') {
    finding.challenger = 'refuted';
    finding.outcome = 'refuted';
    finding.refutation = {
      by: 'Challenger',
      reason: verdictDetail(keyword, line),
    };
  } else if (keyword === 'DOWNGRADE') {
    const from = finding.severity;

    finding.challenger = 'downgrade';
    finding.severity = downgradedSeverity(from, line);
    finding.notes.push(
      `challenger downgraded it from ${from} to ${finding.severity}`
    );
  } else if (keyword === 'REQUIREMENT-CONFLICT') {
    finding.challenger = 'requirement-conflict';

    const detail = verdictDetail(keyword, line);

    if (detail !== '') {
      finding.question = detail.slice(0, VERDICT_TEXT_LIMIT);
      delete finding.isQuestionCarried;
    }

    // Unlike `detail`, the judge's note keeps everything after the first colon.
    const colon = line.indexOf(':');
    const noteDetail = (colon === -1 ? line : line.slice(colon + 1))
      .trim()
      .slice(0, VERDICT_TEXT_LIMIT);
    const question = `${finding.id} (${findingLocation(finding)}): ${noteDetail}`;

    finding.notes.push(`challenger: requirement conflict: ${question}`);

    if (!isCriticalOrMajor(finding)) finding.outcome = 'recorded';
  } else {
    finding.challenger = 'stands';
  }

  logEvent(context, {
    finding: finding.id,
    kind: 'challenger',
    severity: finding.severity,
    verdict: finding.challenger,
  });
};

/**
 * Leaves `finding` open, as a STANDS would, but marked: no challenger ruled on
 * it, so the judge and the record say so rather than show a verdict. The judge
 * reads the mark when it rules at the bound: the specialist route tries a fix
 * first, since one that holds needs no ruling, and the default route, with no
 * judge at the bound, parks on it or, unattended, escalates.
 */
const markNotChallenged = (context: FlowContext, finding: Finding): void => {
  finding.challenger = 'not-challenged';
  finding.challengerText = NOT_CHALLENGED_TEXT;
  finding.notes.push(`challenger: ${NOT_CHALLENGED_TEXT}`);
  logEvent(context, {
    finding: finding.id,
    kind: 'challenger',
    severity: finding.severity,
    verdict: finding.challenger,
  });
};

const challengeOne = async (
  context: FlowContext,
  finding: Finding,
  {options, treeBefore}: {options: ChallengeOptions; treeBefore: string}
): Promise<void> => {
  const reply = await callChallenger(context, {
    agent: 'audit-refuter',
    kind: 'challenger',
    label: `Second look: ${publicName(finding)}`,
    prompt: readPrompt(context, 'challenger', {
      BRIEF_FILE: context.briefFile,
      LOCATION: findingLocation(finding),
      RANGE: `${context.base}...HEAD`,
      SCENARIO: finding.failureScenario,
      SEVERITY: finding.severity,
      SUMMARY: finding.summary,
      THREAT_MODEL_FILE: threatModelFile(context.machineryRoot),
    }),
    shape: 'agentRead',
    step: freshStep(context, `challenge-${publicStem(context, finding)}`),
    treeBefore,
  });

  if (reply === undefined) {
    markNotChallenged(context, finding);

    return;
  }

  applyChallengerReply(
    context,
    finding,
    options.isCitationRequired ? requireCitation(context, reply) : reply
  );
};

/** The findings still open at Critical or Major. */
export const confirmedFindings = (findings: readonly Finding[]): Finding[] =>
  findings.filter(
    (finding) => finding.outcome === 'open' && isCriticalOrMajor(finding)
  );

const isOpenConflict = (finding: Finding): boolean =>
  finding.challenger === 'requirement-conflict' && finding.outcome === 'open';

const conflictParkReason = (finding: Finding): string => {
  const subject =
    finding.isSecurity ?
      publicName(finding)
    : `the ${finding.severity} finding ${finding.id}`;

  return `${subject} conflicts with a stated requirement: every repair breaks another`;
};

/**
 * Challenges every open Critical or Major in `findings`, a bounded number at
 * once, then settles the requirement conflicts they raised. A failure stops
 * new calls, and every running call settles before the audit stops, so no
 * child outlives the stop.
 */
export const challengeFindings = async (
  context: FlowContext,
  findings: readonly Finding[],
  options: ChallengeOptions
): Promise<void> => {
  const queue = confirmedFindings(findings);
  const failures: unknown[] = [];
  // One for all: a challenger can start while a file another one left is there.
  const treeBefore = snapshotTree(context.effects, context.root);
  let next = 0;

  // Each worker takes the next finding when its call settles, so at most the
  // cap run at once; a stop leaves the rest of the queue unstarted.
  const worker = async (): Promise<void> => {
    const finding = queue[next];

    if (finding === undefined || failures.length > 0) return;

    next += 1;

    try {
      await challengeOne(context, finding, {options, treeBefore});
    } catch (error) {
      failures.push(error);
    }

    await worker();
  };

  await Promise.allSettled(
    Array.from(
      {length: Math.min(MAXIMUM_CONCURRENT_CHALLENGERS, queue.length)},
      worker
    )
  );

  const conflicts = queue.filter(isOpenConflict);

  // A requirement conflict outranks an interruption: a rerun would meet the
  // same conflict, so the human question is the useful stop. Nothing rules
  // on it then, since the interruption may be a rate limit the ruling would
  // meet too; a person's accept still settles it.
  const parking = await options.settleConflicts(context, conflicts, {
    isRulingAllowed: failures.length === 0,
  });
  const [first] = parking;

  if (first !== undefined) {
    context.state.isConflictPark = true;

    throw new AuditStop('parked', conflictParkReason(first), parking);
  }

  if (failures.length > 0) throw failures[0];
};

/** Settles a fixer's dispute of `finding` against the brief. */
export const settleDispute = async (
  context: FlowContext,
  finding: Finding,
  reason: string
): Promise<void> => {
  const step = freshStep(context, `dispute-${publicStem(context, finding)}`);
  const reply = await callChallenger(context, {
    agent: 'audit-refuter',
    kind: 'dispute',
    label: `Dispute: ${publicName(finding)}`,
    prompt: readPrompt(context, 'dispute', {
      BRIEF_FILE: context.briefFile,
      LOCATION: findingLocation(finding),
      REASON: reason,
      SCENARIO: finding.failureScenario,
      SUMMARY: finding.summary,
    }),
    shape: 'agentRead',
    step,
  });

  // A call that failed twice is no verdict: a Critical or Major stays open
  // with only a note saying so (no mark the park or the comment reads), and a
  // Minor is recorded with no question, since no reading of the brief raised
  // one.
  if (reply === undefined) {
    finding.outcome = isCriticalOrMajor(finding) ? 'open' : 'recorded';
    finding.notes.push(
      `dispute: ${reason.slice(0, NOTE_TEXT_LIMIT)}; brief: ${NOT_SETTLED_TEXT}`
    );
    logEvent(context, {
      finding: finding.id,
      kind: 'dispute',
      outcome: finding.outcome,
      verdict: 'not-settled',
    });

    return;
  }

  const verdict = findVerdict(reply, disputeKeywords);
  const keyword = verdict?.keyword ?? 'BRIEF-SILENT';
  const line = verdict?.line ?? 'BRIEF-SILENT (no verdict line)';

  finding.notes.push(
    `dispute: ${reason.slice(0, NOTE_TEXT_LIMIT)}; brief: ${line.slice(0, NOTE_TEXT_LIMIT)}`
  );

  // The no-verdict fallback line is the driver's own, not the model's words.
  const detail = verdict === undefined ? '' : verdictDetail(keyword, line);

  if (keyword === 'BRIEF-REQUIRES') {
    finding.outcome = 'open';
    const colon = line.indexOf(':');

    finding.direction =
      (colon === -1 ? line : line.slice(colon + 1)).trim() || line;
  } else if (
    keyword === 'BRIEF-CONTRADICTS' &&
    finding.challenger === 'requirement-conflict' &&
    finding.isJudgeRedirected === true
  ) {
    // The judge redirected this conflict by the brief's stated precedence;
    // a dispute reading the losing side cannot overturn that ruling.
    finding.outcome = 'open';
  } else if (keyword === 'BRIEF-CONTRADICTS') {
    finding.outcome = 'disputed';
    finding.refutation = {by: 'Requirements', reason: detail};
  } else if (
    isCriticalOrMajor(finding) &&
    (finding.challenger === 'stands' ||
      finding.challenger === 'downgrade' ||
      finding.challenger === 'not-challenged' ||
      finding.challenger === 'requirement-conflict')
  ) {
    finding.outcome = 'open';
  } else {
    finding.outcome = 'recorded';

    if (detail !== '') {
      finding.question = detail;
      delete finding.isQuestionCarried;
    }
  }

  logEvent(context, {
    finding: finding.id,
    kind: 'dispute',
    outcome: finding.outcome,
    verdict: keyword,
  });
};
