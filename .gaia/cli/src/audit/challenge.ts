/**
 * Challengers try to refute each Critical or Major finding against the code
 * and the brief; a dispute settles a fixer's refusal from the brief alone.
 */
import path from 'node:path';
import type {CallResult, CallSpec} from './model.js';
import {AuditStop, readPrompt} from './model.js';
import type {Finding, FlowContext, Severity} from './state.js';
import {isCriticalOrMajor, logEvent, severities} from './state.js';
import {callStep, sleep} from './step-helpers.js';

// Bounds the burst of children against the per-minute rate limit; a
// challenger past the cap waits for a free slot.
const MAXIMUM_CONCURRENT_CHALLENGERS = 6;

// A per-minute limit clears within the minute, so one wait of a minute
// separates a burst from a real usage cut.
const RATE_LIMIT_RETRY_MILLISECONDS = 60_000;

const VERDICT_TEXT_LIMIT = 600;
const NOTE_TEXT_LIMIT = 300;

const challengerKeywords = [
  'DOWNGRADE',
  'REFUTED',
  'REQUIREMENT-CONFLICT',
  'STANDS',
] as const;
const disputeKeywords = [
  'BRIEF-CONTRADICTS',
  'BRIEF-REQUIRES',
  'BRIEF-SILENT',
] as const;

// A verdict line may carry list or emphasis markup around its text.
const LEADING_MARKUP = new Set([' ', '\t', '*', '-', '>', '`']);
const TRAILING_MARKUP = new Set([' ', '\t', '\r', '*', '`']);

type StepSpec = Omit<CallSpec, 'deadlineSeconds'>;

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
 * interrupted reason and a commit message. A security finding takes its
 * position in the local record, unique without being its id.
 */
export const publicStem = (context: FlowContext, finding: Finding): string =>
  finding.isSecurity ?
    `security-${context.state.findings.indexOf(finding) + 1}`
  : pathSafe(finding.id);

// The Open requirement questions line for a security finding; the full
// question stays in the finding's notes.
const SECURITY_QUESTION =
  'A security finding raised a requirement question (recorded locally).';

/** `file:line`, or the file alone when the finding names no line. */
export const findingLocation = (
  finding: Pick<Finding, 'file' | 'line'>
): string =>
  finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;

const callRetryingRateLimit = async (
  context: FlowContext,
  spec: StepSpec
): Promise<CallResult> => {
  const first = await context.call(spec);

  if (!first.isRateLimited) return first;

  await sleep(context, RATE_LIMIT_RETRY_MILLISECONDS);

  const second = await context.call({
    ...spec,
    label: `${spec.label} (retry)`,
    step: `${spec.step}-retry`,
  });

  if (second.isRateLimited) {
    throw new AuditStop('interrupted', `${spec.step} hit a rate limit`);
  }

  return second;
};

const stripMarkup = (text: string): string => {
  let start = 0;
  let end = text.length;

  while (start < end && LEADING_MARKUP.has(text.charAt(start))) start += 1;
  while (end > start && TRAILING_MARKUP.has(text.charAt(end - 1))) end -= 1;

  return text.slice(start, end);
};

// A reply that echoes the option list before answering carries lines like
// `REFUTED: <evidence>`; the placeholder is not a verdict.
const PLACEHOLDER_DETAIL = /^<[^<>]*>$/;

/** The first line of `reply` that opens with a keyword, and that keyword. */
const findVerdict = <Keyword extends string>(
  reply: string,
  keywords: readonly Keyword[]
): undefined | {keyword: Keyword; line: string} => {
  for (const line of reply.split('\n').map(stripMarkup)) {
    const keyword = keywords.find(
      (candidate) =>
        line.startsWith(candidate) &&
        !/[\w-]/.test(line.charAt(candidate.length))
    );

    if (
      keyword !== undefined &&
      !PLACEHOLDER_DETAIL.test(
        line
          .slice(keyword.length)
          .replace(/^\s*:?\s*/, '')
          .trim()
      )
    ) {
      return {keyword, line};
    }
  }

  return undefined;
};

/** The text after a verdict keyword's colon, or the line when it has none. */
/** The text after a verdict line's `KEYWORD:`; the whole line when it has no colon. */
export const verdictDetail = (line: string): string => {
  const colon = line.indexOf(':');

  return (colon === -1 ? line : line.slice(colon + 1)).trim();
};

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
 * Applies one challenger reply to its finding. Returns the park reason when
 * the reply is a requirement conflict on a Critical or Major.
 */
export const applyChallengerReply = (
  context: FlowContext,
  finding: Finding,
  reply: string
): string | undefined => {
  const verdict = findVerdict(reply, challengerKeywords);
  const keyword = verdict?.keyword ?? 'STANDS';
  const line = (verdict?.line ?? 'STANDS (no verdict line)').slice(
    0,
    VERDICT_TEXT_LIMIT
  );

  finding.challengerText = line;

  if (keyword === 'REFUTED') {
    finding.challenger = 'refuted';
    finding.outcome = 'refuted';
  } else if (keyword === 'DOWNGRADE') {
    const from = finding.severity;

    finding.challenger = 'downgrade';
    finding.severity = downgradedSeverity(from, line);
    finding.notes.push(
      `challenger downgraded it from ${from} to ${finding.severity}`
    );
  } else if (keyword === 'REQUIREMENT-CONFLICT') {
    finding.challenger = 'requirement-conflict';

    finding.question = verdictDetail(line);

    const question = `${finding.id} (${findingLocation(finding)}): ${finding.question}`;

    context.state.requirementQuestions.push(
      finding.isSecurity ? SECURITY_QUESTION : question
    );
    finding.notes.push(`challenger: requirement conflict: ${question}`);

    if (isCriticalOrMajor(finding)) {
      logEvent(context, {
        finding: finding.id,
        kind: 'challenger',
        verdict: finding.challenger,
      });

      const subject =
        finding.isSecurity ?
          publicName(finding)
        : `the ${finding.severity} finding ${finding.id}`;

      return `${subject} conflicts with a stated requirement: every repair breaks another`;
    }

    finding.outcome = 'recorded';
  } else {
    finding.challenger = 'stands';
  }

  logEvent(context, {
    finding: finding.id,
    kind: 'challenger',
    severity: finding.severity,
    verdict: finding.challenger,
  });

  return undefined;
};

const challengeOne = async (
  context: FlowContext,
  finding: Finding
): Promise<string | undefined> => {
  const result = await callRetryingRateLimit(context, {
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
    }),
    shape: 'agentRead',
    step: freshStep(context, `challenge-${publicStem(context, finding)}`),
  });

  return applyChallengerReply(context, finding, result.result);
};

/** The findings still open at Critical or Major. */
export const confirmedFindings = (findings: readonly Finding[]): Finding[] =>
  findings.filter(
    (finding) => finding.outcome === 'open' && isCriticalOrMajor(finding)
  );

/**
 * Challenges every open Critical or Major in `findings`, a bounded number at
 * once. A requirement conflict stops new calls, and every running call
 * settles before the audit parks, so no child outlives the stop.
 */
export const challengeFindings = async (
  context: FlowContext,
  findings: readonly Finding[]
): Promise<void> => {
  const queue = confirmedFindings(findings);
  const parkReasons: string[] = [];
  const failures: unknown[] = [];
  let next = 0;

  // Each worker takes the next finding when its call settles, so at most the
  // cap run at once; a stop leaves the rest of the queue unstarted.
  const worker = async (): Promise<void> => {
    const finding = queue[next];

    if (
      finding === undefined ||
      parkReasons.length > 0 ||
      failures.length > 0
    ) {
      return;
    }

    next += 1;

    try {
      const reason = await challengeOne(context, finding);

      if (reason !== undefined) parkReasons.push(reason);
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

  // A requirement conflict outranks an interruption: a rerun would meet the
  // same conflict, so the human question is the useful stop.
  const [parkReason] = parkReasons;

  if (parkReason !== undefined) throw new AuditStop('parked', parkReason);
  if (failures.length > 0) throw failures[0];
};

/** Settles a fixer's dispute of `finding` against the brief. */
export const settleDispute = async (
  context: FlowContext,
  finding: Finding,
  reason: string
): Promise<void> => {
  const step = freshStep(context, `dispute-${publicStem(context, finding)}`);
  const result = await callStep(context, {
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

  const verdict = findVerdict(result.result, disputeKeywords);
  const keyword = verdict?.keyword ?? 'BRIEF-SILENT';
  const line = verdict?.line ?? 'BRIEF-SILENT (no verdict line)';

  finding.notes.push(
    `dispute: ${reason.slice(0, NOTE_TEXT_LIMIT)}; brief: ${line.slice(0, NOTE_TEXT_LIMIT)}`
  );

  if (keyword === 'BRIEF-REQUIRES') {
    finding.outcome = 'open';
    finding.direction = verdictDetail(line) || line;
  } else if (keyword === 'BRIEF-CONTRADICTS') {
    finding.outcome = 'disputed';
  } else if (
    isCriticalOrMajor(finding) &&
    (finding.challenger === 'stands' || finding.challenger === 'downgrade')
  ) {
    finding.outcome = 'open';
  } else {
    finding.outcome = 'recorded';
    finding.question = verdictDetail(line);
    context.state.requirementQuestions.push(
      finding.isSecurity ? SECURITY_QUESTION : (
        `${finding.id} (${findingLocation(finding)}): ${finding.summary} The fixer disputed it and the requirements are silent: ${finding.question}`
      )
    );
  }

  logEvent(context, {
    finding: finding.id,
    kind: 'dispute',
    outcome: finding.outcome,
    verdict: keyword,
  });
};
