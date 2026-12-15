/**
 * The judge: one fresh read-only call on a Critical or Major still standing
 * at the audit's bound. It refutes, redirects or parks; it never accepts.
 */
import {z} from 'zod';
import {settleAcceptedByDesign} from './accept-settle.js';
import {citedFileLines} from './challenge-verdict.js';
import {
  findingLocation,
  freshStep,
  publicName,
  publicStem,
} from './challenge.js';
import {citesResolvableFileLine, VERDICT_TEXT_LIMIT} from './citation.js';
import {firstSentence} from './comment-format.js';
import {readPrompt} from './model.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep, parseJson} from './step-helpers.js';

const judgeDecisions = ['park', 'redirect', 'refute'] as const;

type JudgeDecision = (typeof judgeDecisions)[number];

const judgeOutputSchema = z.object({
  approach: z.string(),
  decision: z.literal(judgeDecisions),
  evidence: z.string(),
  reasoning: z.string(),
});

export const JUDGE_OUTPUT_SCHEMA = z.toJSONSchema(judgeOutputSchema);

// What the judge returned, read leniently: an unknown decision is still
// recorded as what it asked for before it is read as a park.
const judgeReplySchema = judgeOutputSchema
  .extend({decision: z.string()})
  .partial();

const RULING_REASONING_LIMIT = 600;

/** The judge's ruling: `asked` is what it returned, `decision` what stands. */
export type JudgeRuling = {
  approach: string;
  asked: string;
  decision: JudgeDecision;
  evidence: string;
  reasoning: string;
};

// A finding's source is the step label of the review that raised it, and
// every fix review's label, a redirect's included, carries `fix-review`.
const isFixReviewFinding = (finding: Finding): boolean =>
  finding.source.includes('fix-review');

const readReply = (
  structured: unknown,
  text: string
): z.infer<typeof judgeReplySchema> => {
  const fromStructured = judgeReplySchema.safeParse(structured);

  if (structured !== undefined && fromStructured.success) {
    return fromStructured.data;
  }

  const openBrace = text.indexOf('{');
  const closeBrace = text.lastIndexOf('}');
  const fromText = judgeReplySchema.safeParse(
    openBrace === -1 || closeBrace < openBrace ?
      undefined
    : parseJson(text.slice(openBrace, closeBrace + 1))
  );

  return fromText.success ? fromText.data : {};
};

// Shorter text is too likely to sit inside any evidence by chance.
const MINIMUM_QUOTED_LENGTH = 12;

// Whether `evidence` quotes a line of the brief verbatim: a requirement's
// text after its `- <id> (<source>): ` prefix, or a whole line less its list
// marker. A conflict refute's evidence is the precedence the brief states, so
// it must be the brief's own words, not the judge's paraphrase.
const quotesBriefLine = (context: FlowContext, evidence: string): boolean =>
  (context.effects.readFile(context.briefFile) ?? '')
    .split('\n')
    .map((line) => line.trim().replace(/^[-*]\s+/, ''))
    .flatMap((line) => [line, line.replace(/^[^:]*\):\s*/, '')])
    .some(
      (quoted) =>
        quoted.length >= MINIMUM_QUOTED_LENGTH && evidence.includes(quoted)
    );

// A requirement conflict is ruled from the brief alone, so its refute cites
// the brief's precedence line, never a `file:line`.
const standingDecision = (
  context: FlowContext,
  reply: z.infer<typeof judgeReplySchema>,
  finding: Finding
): JudgeDecision => {
  const decision = judgeDecisions.find((value) => value === reply.decision);

  if (finding.challenger === 'requirement-conflict' && decision === 'refute') {
    return quotesBriefLine(context, reply.evidence ?? '') ? 'refute' : 'park';
  }

  if (
    decision === 'refute' &&
    !citesResolvableFileLine(context, reply.evidence ?? '')
  ) {
    return 'park';
  }

  // The summary comment shows only the reasoning's first sentence. A refute
  // whose reasoning cites file:line, but only after that sentence, would
  // show a row with no evidence for a finding thrown out unreviewed.
  if (
    decision === 'refute' &&
    citedFileLines(reply.reasoning ?? '').length > 0 &&
    !citesResolvableFileLine(context, firstSentence(reply.reasoning ?? ''))
  ) {
    return 'park';
  }

  if (decision === 'redirect' && (reply.approach ?? '').trim() === '') {
    return 'park';
  }

  return decision ?? 'park';
};

/** Asks the judge to rule on `finding`, recording the ruling line. */
export const judgeFinding = async (
  context: FlowContext,
  finding: Finding,
  why: string
): Promise<JudgeRuling> => {
  const fixes =
    context.state.fixes
      .filter((fix) => fix.isCommitted)
      .map((fix) => `${fix.before}..${fix.after} (${fix.label})`)
      .join('\n') || 'none committed';
  const reviews = context.state.findings
    .filter(isFixReviewFinding)
    .map(({file, line, outcome, severity, source, summary}) => ({
      file,
      line,
      outcome,
      severity,
      source,
      summary,
    }));
  const step = freshStep(context, `judge-${publicStem(context, finding)}`);
  const result = await callStep(context, {
    jsonSchema: JUDGE_OUTPUT_SCHEMA,
    kind: 'judge',
    label: `Judge: ${publicName(finding)}`,
    model: 'opus',
    prompt: readPrompt(context, 'judge', {
      BRIEF_FILE: context.briefFile,
      CHALLENGER: finding.challengerText ?? 'none',
      FINDING: JSON.stringify(
        {
          failure_scenario: finding.failureScenario,
          file: finding.file,
          line: finding.line,
          notes: finding.notes,
          severity: finding.severity,
          summary: finding.summary,
        },
        undefined,
        2
      ),
      FIXES: fixes,
      REVIEWS: JSON.stringify(reviews, undefined, 2),
      WHY: why,
    }),
    shape: 'readOnly',
    step,
  });

  const reply = readReply(result.structured, result.result);
  const ruling: JudgeRuling = {
    approach: reply.approach ?? '',
    asked: reply.decision ?? 'none',
    decision: standingDecision(context, reply, finding),
    evidence: reply.evidence ?? '',
    reasoning: reply.reasoning ?? '',
  };

  const reasoning = ruling.reasoning.slice(0, RULING_REASONING_LIMIT);

  // The rulings reach the public PR comment, so each keeps a line with no id,
  // location or model text, which `publicRunText` shows once its finding is
  // security, whenever the mark arrives.
  context.state.rulings.push({
    findingId: finding.id,
    securityText: `Judge on a security finding: ${ruling.decision}.`,
    text: `Judge on ${finding.id} (${findingLocation(finding)}): ${ruling.decision} (asked ${ruling.asked}). ${reasoning}`,
  });
  logEvent(context, {
    asked: ruling.asked,
    decision: ruling.decision,
    finding: finding.id,
    kind: 'judge',
    ...(finding.isSecurity ? {reasoning} : {}),
  });

  return ruling;
};

const CONFLICT_WHY =
  'the challenger found a requirement conflict: every repair breaks a stated requirement';

/**
 * Rules on each open requirement conflict in `conflicts` and returns the ones
 * that still park. A person's accept settles one with no ruling, so a
 * same-head rerun honors it. The judge settles the rest from the brief's
 * stated precedence: a refute disputes the finding, a redirect sets its
 * repair. A security finding, and one the judge parks, still park.
 */
export const settleConflicts = async (
  context: FlowContext,
  conflicts: readonly Finding[],
  judge: typeof judgeFinding = judgeFinding
): Promise<Finding[]> => {
  settleAcceptedByDesign(context.state.everyAccept ?? [], conflicts);

  // Every ruling settles before a failed one stops the audit, so no child
  // outlives the stop.
  const settled = await Promise.allSettled(
    conflicts
      .filter((finding) => finding.outcome === 'open')
      .map(async (finding): Promise<Finding | undefined> => {
        if (finding.isSecurity) return finding;

        const ruling = await judge(context, finding, CONFLICT_WHY);

        if (ruling.decision === 'park') return finding;

        if (ruling.decision === 'refute') {
          finding.outcome = 'disputed';
          finding.refutation = {
            by: 'Requirements',
            reason: ruling.evidence.slice(0, VERDICT_TEXT_LIMIT),
          };
        } else {
          finding.direction = ruling.approach;
        }

        return undefined;
      })
  );
  const failed = settled.find((result) => result.status === 'rejected');

  if (failed !== undefined) throw failed.reason;

  return settled
    .map((result) => (result.status === 'fulfilled' ? result.value : undefined))
    .filter((finding) => finding !== undefined);
};
