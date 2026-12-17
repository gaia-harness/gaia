/**
 * One read-only call on a judge's redirect before a fixer follows it: whether
 * its direction breaks a requirement in the brief, or needs an edit the fixer
 * may not make. Either parks the run with no fix paid for.
 */
import {z} from 'zod';
import path from 'node:path';
import {freshStep, publicName, publicStem} from './challenge.js';
import {
  enforcementPromptList,
  protectedPromptList,
  readEnforcementPaths,
} from './fix-routing.js';
import {readPrompt} from './model.js';
import {oneLine} from './requirement-quotes.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep, readStructuredReply} from './step-helpers.js';

const PROMPT = 'direction-check';

const answers = ['conflicts', 'consistent', 'infeasible'] as const;

const directionCheckSchema = z.object({
  answer: z.literal(answers),
  barred: z.string(),
  requirement: z.string(),
  requirement_id: z.string(),
  step: z.string(),
});

export const DIRECTION_CHECK_SCHEMA = z.toJSONSchema(directionCheckSchema);

type DirectionCheck = z.infer<typeof directionCheckSchema>;

// The reason is one line of the record and the status, so each quoted part is
// cut to leave room for the other.
const PART_LIMIT = 120;

const part = (text: string): string => oneLine(text).slice(0, PART_LIMIT);

// A conflict must name a requirement the brief holds, and either answer the
// step it is about: without them the park would give a person nothing to act on.
const parkReason = (
  context: FlowContext,
  finding: Finding,
  {answer, barred, requirement_id: requirementId, step}: DirectionCheck
): string | undefined => {
  const subject = `the judge's direction for ${publicName(finding)}`;

  if (answer === 'consistent' || part(step) === '') return undefined;

  if (answer === 'conflicts') {
    // The check may name several, or add an id's source beside it.
    const words = new Set(requirementId.split(/[^\w-]+/));
    const named = context.state.requirements
      .map(({id}) => id)
      .filter((id) => words.has(id));

    return named.length === 0 ?
        undefined
      : `${subject} conflicts with ${named.join(' and ')}: ${part(step)}`;
  }

  return part(barred) === '' ? undefined : (
      `${subject} needs an edit the fixer may not make (${part(barred)}): ${part(step)}`
    );
};

/** Records a judge's redirect of `finding`, to be checked before a fixer follows it. */
export const redirectFinding = (finding: Finding, approach: string): void => {
  finding.direction = approach;
  finding.isDirectionUnchecked = true;
};

// The two requirements of a conflict the judge redirected by the brief's stated
// precedence; its direction always breaks the losing one. The finding's notes
// and question are cut, so either could lack a side.
const settledConflict = (finding: Finding): string | undefined =>
  finding.isJudgeRedirected === true ? finding.challengerText : undefined;

// The check's park offers nothing to accept, so two limits are left out where
// the fixer's own refusal ends better: a Minor refused over either is deferred
// or offered for an accept, and a Critical refused over a protected path can be
// named for one.
const limits = (
  context: FlowContext,
  {severity}: Finding
): {approvedFile: string; protectedPaths: string} => ({
  approvedFile: severity === 'Minor' ? '' : (context.approvedFile ?? ''),
  protectedPaths: severity === 'Major' ? protectedPromptList(context) : '',
});

/**
 * Why the run parks before a fixer follows the judge's direction for `finding`,
 * or undefined when the fix goes ahead. A security finding's direction is not
 * checked.
 * A check that cannot run or answer is logged, and the fix goes ahead.
 */
export const checkDirection = async (
  context: FlowContext,
  finding: Finding
): Promise<string | undefined> => {
  if (finding.isSecurity) return undefined;

  const prompts = path.join(context.machineryRoot, '.gaia/audit/prompts');

  // The machinery comes from the merge base, and a branch cut before the check
  // shipped has no prompt for it.
  if (
    context.effects.readFile(path.join(prompts, `${PROMPT}.md`)) === undefined
  ) {
    logEvent(context, {
      finding: finding.id,
      kind: 'direction-check-skipped',
      why: `the merge base has no ${PROMPT} prompt`,
    });

    return undefined;
  }

  const {approvedFile, protectedPaths} = limits(context, finding);
  const result = await callStep(context, {
    jsonSchema: DIRECTION_CHECK_SCHEMA,
    kind: PROMPT,
    label: `Direction check: ${publicName(finding)}`,
    // Sonnet missed a step that drops a requirement's limit, the conflict this
    // check exists for, on every replay of one.
    model: 'opus',
    prompt: readPrompt(context, PROMPT, {
      APPROVED_FILE: approvedFile,
      BRIEF_FILE: context.briefFile,
      DIRECTION: finding.direction ?? '',
      ENFORCEMENT_PATHS: enforcementPromptList(
        readEnforcementPaths(context),
        context.machineryRoot
      ),
      FINDING: JSON.stringify(
        {
          failure_scenario: finding.failureScenario,
          file: finding.file,
          line: finding.line,
          settled_conflict: settledConflict(finding),
          severity: finding.severity,
          summary: finding.summary,
        },
        undefined,
        2
      ),
      FIXER_PROMPT_FILE: path.join(prompts, 'fixer.md'),
      PROTECTED_PATHS: protectedPaths,
    }),
    shape: 'readOnly',
    step: freshStep(context, `${PROMPT}-${publicStem(context, finding)}`),
  });
  const check =
    result.isOk ?
      readStructuredReply(
        directionCheckSchema,
        result.structured,
        result.result
      )
    : undefined;

  logEvent(context, {
    finding: finding.id,
    kind: PROMPT,
    ...(check ?? {answer: 'none'}),
  });

  return check === undefined ? undefined : parkReason(context, finding, check);
};
