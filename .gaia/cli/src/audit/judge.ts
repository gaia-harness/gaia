/**
 * The judge: one fresh read-only call on a Critical or Major still standing
 * at the audit's bound, or on a requirement conflict the challenge step met.
 * It refutes, redirects or parks; it never accepts.
 */
import {z} from 'zod';
import {settleAcceptedConflicts} from './accept-settle.js';
import {AuditStop} from './audit-stop.js';
import {citedFileLines} from './challenge-verdict.js';
import {freshStep, publicName, publicStem} from './challenge.js';
import {citesResolvableFileLine, VERDICT_TEXT_LIMIT} from './citation.js';
import {firstSentence} from './comment-format.js';
import {redirectFinding} from './direction-check.js';
import {fixFilesField} from './fix-files.js';
import {threatModelFile} from './machinery.js';
import {readPrompt} from './model.js';
import {withWordingRepair} from './prompt-parts.js';
import {oneLine} from './requirement-quotes.js';
import {isHeldAsSecurity} from './run-security.js';
import type {Finding, FlowContext, Requirement} from './state.js';
import {logEvent} from './state.js';
import {callStep, readStructuredReply} from './step-helpers.js';

const judgeDecisions = ['park', 'redirect', 'refute'] as const;

type JudgeDecision = (typeof judgeDecisions)[number];

const judgeOutputSchema = z.object({
  approach: z.string(),
  decision: z.literal(judgeDecisions),
  evidence: z.string(),
  fix_files: z.array(z.string()),
  reasoning: z.string(),
});

export const JUDGE_OUTPUT_SCHEMA = z.toJSONSchema(judgeOutputSchema);

// What the judge returned, read leniently: an unknown decision is still
// recorded as what it asked for before it is read as a park.
const judgeReplySchema = judgeOutputSchema
  .extend({decision: z.string(), fix_files: fixFilesField})
  .partial();

/** How many characters of a ruling's reasoning its `events.jsonl` line keeps. */
export const RULING_REASONING_LIMIT = 600;

const JUDGE_CALL_FAILED = 'the judge call failed';

/** The judge's ruling: `asked` is what it returned, `decision` what stands. */
export type JudgeRuling = {
  approach: string;
  asked: string;
  decision: JudgeDecision;
  evidence: string;
  /** The files a redirect's approach has to change, as the judge listed them. */
  fixFiles?: string[];
  reasoning: string;
};

// A finding's source is the step label of the review that raised it, and
// every fix review's label, a redirect's included, carries `fix-review`.
const isFixReviewFinding = (finding: Finding): boolean =>
  finding.source.includes('fix-review');

const readReply = (
  structured: unknown,
  text: string
): z.infer<typeof judgeReplySchema> =>
  readStructuredReply(judgeReplySchema, structured, text) ?? {};

// Shorter text is too likely to sit inside any evidence by chance.
const MINIMUM_QUOTED_LENGTH = 12;

type BriefRequirement = Pick<Requirement, 'id' | 'text'>;

// The distilled requirements the brief was rendered from, not the rendered
// lines: a source can hold any character, a newline included. Each text is
// matched as the brief prints it, collapsed to one line.
const briefRequirements = (context: FlowContext): BriefRequirement[] =>
  context.state.requirements.map(({id, text}) => ({id, text: oneLine(text)}));

// The requirements `text` quotes, verbatim. A requirement whose text sits
// inside a longer requirement `text` also quotes is part of that quote, not
// quoted on its own.
const quotedIn = (
  text: string,
  requirements: readonly BriefRequirement[]
): BriefRequirement[] => {
  const quoted = requirements.filter(
    (requirement) =>
      requirement.text.length >= MINIMUM_QUOTED_LENGTH &&
      text.includes(requirement.text)
  );

  return quoted.filter(
    (requirement) =>
      !quoted.some(
        (other) =>
          other.text.length > requirement.text.length &&
          other.text.includes(requirement.text)
      )
  );
};

// `-` counts as part of an id, so `R1` is not found inside `R1-a`.
const isNamedById = (verdict: string, {id}: BriefRequirement): boolean => {
  const escapedId = id.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`);

  return new RegExp(String.raw`(?<![\w-])${escapedId}(?![\w-])`).test(verdict);
};

// Whether `evidence` quotes, as `quotedIn` reads a quote, a third brief
// requirement: the precedence must be the brief's own words, and neither side
// of the conflict. A requirement whose text sits inside a side's text cannot
// be told apart from a partial quote of that side, so it never counts. With
// fewer than two sides found in the verdict, nothing can be told apart from a
// side, so nothing passes. A distilled precedence line rarely repeats the
// sides' ids or whole text, so which sides it covers, and which it says wins,
// is the judge's reading, not checked here.
const quotesPrecedence = (
  context: FlowContext,
  finding: Finding,
  evidence: string
): boolean => {
  const verdict = finding.challengerText ?? '';
  const requirements = briefRequirements(context);
  const quotedSides = quotedIn(verdict, requirements);
  const sides = requirements.filter(
    (requirement) =>
      quotedSides.includes(requirement) || isNamedById(verdict, requirement)
  );

  return (
    sides.length >= 2 &&
    quotedIn(evidence, requirements).some(
      (requirement) =>
        !sides.some((side) => side.text.includes(requirement.text))
    )
  );
};

// A requirement conflict is ruled from the brief alone, so its refute and its
// redirect cite the brief's precedence line, never a `file:line`.
const standingDecision = (
  context: FlowContext,
  {finding, isConflict}: {finding: Finding; isConflict: boolean},
  reply: z.infer<typeof judgeReplySchema>
): JudgeDecision => {
  const decision = judgeDecisions.find((value) => value === reply.decision);

  if (
    isConflict &&
    (decision === 'refute' || decision === 'redirect') &&
    !quotesPrecedence(context, finding, reply.evidence ?? '')
  ) {
    return 'park';
  }

  if (isConflict && decision === 'refute') return 'refute';

  if (
    decision === 'refute' &&
    !citesResolvableFileLine(
      context,
      reply.evidence ?? '',
      `${reply.evidence ?? ''}\n${reply.reasoning ?? ''}`
    )
  ) {
    return 'park';
  }

  // The summary comment shows only the reasoning's first sentence. A refute
  // whose reasoning cites file:line, but only after that sentence, would
  // show a row with no evidence for a finding thrown out unreviewed.
  if (
    decision === 'refute' &&
    citedFileLines(reply.reasoning ?? '').length > 0 &&
    !citesResolvableFileLine(
      context,
      firstSentence(reply.reasoning ?? ''),
      `${reply.evidence ?? ''}\n${reply.reasoning ?? ''}`
    )
  ) {
    return 'park';
  }

  if (decision === 'redirect' && (reply.approach ?? '').trim() === '') {
    return 'park';
  }

  return decision ?? 'park';
};

type RulingRequest = {finding: Finding; isConflict: boolean; why: string};

// One ruling, recorded. `isConflict` holds a refute or a redirect to the
// brief's stated precedence, and a refute then needs no `file:line`.
const rule = async (
  context: FlowContext,
  {finding, isConflict, why}: RulingRequest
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
    prompt: withWordingRepair(
      context,
      readPrompt(context, 'judge', {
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
        THREAT_MODEL_FILE: threatModelFile(context.machineryRoot),
        WHY: why,
      })
    ),
    shape: 'readOnly',
    step,
  });

  const reply = readReply(result.structured, result.result);
  // A failed or killed call's output is no ruling, whatever it holds.
  const ruling: JudgeRuling =
    result.isOk ?
      {
        approach: reply.approach ?? '',
        asked: reply.decision ?? 'none',
        decision: standingDecision(context, {finding, isConflict}, reply),
        evidence: reply.evidence ?? '',
        fixFiles: reply.fix_files,
        reasoning: reply.reasoning ?? '',
      }
    : {
        approach: '',
        asked: 'none',
        decision: 'park',
        evidence: '',
        reasoning: JUDGE_CALL_FAILED,
      };

  const reasoning = ruling.reasoning.slice(0, RULING_REASONING_LIMIT);

  logEvent(context, {
    asked: ruling.asked,
    decision: ruling.decision,
    finding: finding.id,
    kind: 'judge',
    reasoning,
  });

  return ruling;
};

/** Asks the judge to rule on `finding`, standing at the bound, logging the ruling. */
export const judgeFinding = async (
  context: FlowContext,
  finding: Finding,
  why: string
): Promise<JudgeRuling> => rule(context, {finding, isConflict: false, why});

// The judge prompt reads this reason to rule on precedence alone.
const CONFLICT_WHY =
  'a requirement conflict: every repair breaks a stated requirement';

/** Asks the judge which side of `finding`'s requirement conflict the brief says wins. */
export const judgeConflict = async (
  context: FlowContext,
  finding: Finding
): Promise<JudgeRuling> =>
  rule(context, {finding, isConflict: true, why: CONFLICT_WHY});

// The judge's ruling on `finding`'s conflict, or `interrupted` when a rate
// limit stopped the call: it would meet the rest too.
const rulingUnlessInterrupted = async (
  context: FlowContext,
  finding: Finding,
  judge: typeof judgeConflict
): Promise<'interrupted' | JudgeRuling> => {
  try {
    return await judge(context, finding);
  } catch (error) {
    if (error instanceof AuditStop && error.verdict === 'interrupted') {
      return 'interrupted';
    }

    throw error;
  }
};

// Applies a conflict ruling to `finding`: whether it settled the conflict.
const applyConflictRuling = (
  finding: Finding,
  ruling: JudgeRuling
): boolean => {
  if (ruling.decision === 'refute') {
    finding.outcome = 'disputed';
    finding.isPrecedenceSettled = true;
    finding.refutation = {
      by: 'Requirements',
      reason: ruling.evidence.slice(0, VERDICT_TEXT_LIMIT),
    };

    return true;
  }

  if (ruling.decision === 'redirect') {
    redirectFinding(finding, ruling);
    finding.isConflictDirection = true;
    finding.isJudgeRedirected = true;

    return true;
  }

  return false;
};

/**
 * Rules on each open requirement conflict in `conflicts` and returns the ones
 * that still park. A person's conflict accept on this head settles one with no
 * ruling, security included, so a same-head rerun that raises it again honors
 * it; an accept of any other park does not. The judge settles the rest from the brief's stated precedence: a refute disputes
 * the finding, a redirect sets its repair. One the security handling holds is
 * never ruled on, so it parks, and so does one the judge parks, and every one left
 * unruled when `isRulingAllowed` is false or a ruling is interrupted.
 */
export const settleConflicts = async (
  context: FlowContext,
  conflicts: readonly Finding[],
  {
    isRulingAllowed = true,
    judge = judgeConflict,
  }: {isRulingAllowed?: boolean; judge?: typeof judgeConflict} = {}
): Promise<Finding[]> => {
  const open = conflicts.filter((conflict) => conflict.outcome === 'open');

  settleAcceptedConflicts(context.state.headAccepts ?? [], conflicts);

  // A person's accept answered the conflict, so neither its question nor the
  // conflict verdict may publish it as an unsettled requirement question.
  for (const finding of open) {
    if (finding.outcome === 'recorded') {
      delete finding.question;
      delete finding.isQuestionCarried;
      delete finding.challenger;
    }
  }

  const parking: Finding[] = [];
  let isRuling = isRulingAllowed;

  for (const finding of conflicts.filter(
    (conflict) => conflict.outcome === 'open'
  )) {
    const ruling =
      isHeldAsSecurity(context.state.findings, finding) || !isRuling ?
        undefined
        // eslint-disable-next-line no-await-in-loop -- one Opus ruling at a time keeps this burst, right after the challengers', clear of the rate limit
      : await rulingUnlessInterrupted(context, finding, judge);

    if (ruling === 'interrupted') isRuling = false;

    if (typeof ruling !== 'object' || !applyConflictRuling(finding, ruling)) {
      parking.push(finding);
    }
  }

  return parking;
};
