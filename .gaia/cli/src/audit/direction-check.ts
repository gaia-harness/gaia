/**
 * One read-only call on a judge's redirect before a fixer follows it: whether
 * its direction breaks a requirement in the brief, or needs an edit the fixer
 * may not make. Either parks the run with no fix paid for, except an edit whose
 * refusal by the fixer ends better (`isLeftToFixer`) and a Critical's on a
 * protected path, which the check is not told of.
 */
import {z} from 'zod';
import path from 'node:path';
import {freshStep, publicName, publicStem} from './challenge.js';
import {setFixFiles} from './fix-files.js';
import {
  enforcementPromptList,
  protectedPromptList,
  readEnforcementPaths,
} from './fix-routing.js';
import {readPrompt} from './model.js';
import {oneLine} from './requirement-quotes.js';
import {isHeldAsSecurity} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep, readStructuredReply} from './step-helpers.js';

const PROMPT = 'direction-check';

const answers = [
  'conflicts',
  'consistent',
  'infeasible',
  'over-budget',
] as const;

const directionCheckSchema = z.object({
  answer: z.literal(answers),
  barred: z.string(),
  is_on_enforcement_list: z.boolean(),
  requirement: z.string(),
  requirement_id: z.string(),
  step: z.string(),
});

export const DIRECTION_CHECK_SCHEMA = z.toJSONSchema(directionCheckSchema);

// The prompt is the merge base's, and an older one does not name the field, so
// a reply without it keeps the rest of its answer.
const directionReplySchema = directionCheckSchema.extend({
  is_on_enforcement_list: z.boolean().catch(false),
});

type DirectionCheck = z.infer<typeof directionCheckSchema>;

// The reason is one line of the record and the status, so each quoted part is
// cut to leave room for the other.
const PART_LIMIT = 120;

const part = (text: string): string => oneLine(text).slice(0, PART_LIMIT);

/** Why a judge's direction cannot be followed, and the findings its park may offer for an accept. */
export type BadDirection = {reason: string; stopping: readonly Finding[]};

// A refusal by the fixer ends better than this park: a Minor's is deferred,
// recorded or offered for an accept, and a fix past its scope budget parks with
// the overrun named, which an accept settles on every later head.
const isLeftToFixer = (
  {severity}: Finding,
  {answer}: DirectionCheck
): boolean =>
  answer === 'over-budget' || (answer === 'infeasible' && severity === 'Minor');

// A conflict must name a requirement the brief holds, and either answer the
// step it is about: without them the park would give a person nothing to act on.
const badDirection = (
  context: FlowContext,
  finding: Finding,
  {answer, barred, requirement_id: requirementId, step}: DirectionCheck
): BadDirection | undefined => {
  const subject = `the judge's direction for ${publicName(finding)}`;
  // The reason is published, and either part describes the finding.
  const shown = (text: string): string =>
    finding.isSecurity ? 'recorded locally' : part(text);

  if (answer === 'consistent' || part(step) === '') return undefined;

  if (answer === 'conflicts') {
    // The check may name several, or add an id's source beside it.
    const words = new Set(requirementId.split(/[^\w-]+/));
    const named = context.state.requirements
      .map(({id}) => id)
      .filter((id) => words.has(id));

    return named.length === 0 ?
        undefined
      : {
          reason: `${subject} conflicts with ${named.join(' and ')}: ${shown(step)}`,
          stopping: [],
        };
  }

  return part(barred) === '' ? undefined : (
      {
        reason: `${subject} needs an edit the fixer may not make (${shown(barred)}): ${shown(step)}`,
        stopping: [finding],
      }
    );
};

/** Records a judge's redirect of `finding`, to be checked before a fixer follows it. */
export const redirectFinding = (
  finding: Finding,
  {approach, fixFiles}: {approach: string; fixFiles?: string[]}
): void => {
  finding.direction = approach;
  setFixFiles(finding, fixFiles);
  finding.isDirectionUnchecked = true;
  finding.isJudgeDirected = true;
  delete finding.isConflictDirection;
};

// The two requirements of a conflict the judge redirected by the brief's stated
// precedence; its direction always breaks the losing one. The finding's notes
// and question are cut, so either could lack a side.
const settledConflict = (finding: Finding): string | undefined =>
  finding.isJudgeRedirected === true ? finding.challengerText : undefined;

/**
 * Why the run parks before a fixer follows the judge's direction for `finding`,
 * or undefined when the fix goes ahead. The direction of a finding the security
 * handling holds is not checked.
 * A check that cannot run or answer is logged, and the fix goes ahead.
 */
export const checkDirection = async (
  context: FlowContext,
  finding: Finding
): Promise<BadDirection | undefined> => {
  if (isHeldAsSecurity(context.state.findings, finding)) return undefined;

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

  const enforcementPaths = readEnforcementPaths(context);
  const result = await callStep(context, {
    jsonSchema: DIRECTION_CHECK_SCHEMA,
    kind: PROMPT,
    label: `Direction check: ${publicName(finding)}`,
    // Sonnet missed a step that drops a requirement's limit, the conflict this
    // check exists for, on every replay of one.
    model: 'opus',
    prompt: readPrompt(context, PROMPT, {
      APPROVED_FILE: context.approvedFile ?? '',
      BRIEF_FILE: context.briefFile,
      DIRECTION: finding.direction ?? '',
      ENFORCEMENT_PATHS: enforcementPromptList(
        enforcementPaths,
        context.machineryRoot
      ),
      FINDING: JSON.stringify(
        {
          failure_scenario: finding.failureScenario,
          file: finding.file,
          fix_files: finding.fixFiles,
          line: finding.line,
          settled_conflict: settledConflict(finding),
          severity: finding.severity,
          summary: finding.summary,
        },
        undefined,
        2
      ),
      FIXER_PROMPT_FILE: path.join(prompts, 'fixer.md'),
      // A Critical's fixer is tried first: it may repair another way, and a
      // refusal over a protected path can still be named for an accept.
      PROTECTED_PATHS:
        finding.severity === 'Major' ? protectedPromptList(context) : '',
    }),
    shape: 'readOnly',
    step: freshStep(context, `${PROMPT}-${publicStem(context, finding)}`),
  });
  const check =
    result.isOk ?
      readStructuredReply(
        directionReplySchema,
        result.structured,
        result.result
      )
    : undefined;

  logEvent(context, {
    finding: finding.id,
    kind: PROMPT,
    ...(check ?? {answer: 'none'}),
  });

  // Left to the fixer below; this lets the full loop defer it when the fixer
  // declines it or its fix is abandoned. A listed path in `barred` or `step`
  // counts too: a merge base's older prompt does not explain the field.
  if (
    finding.severity === 'Minor' &&
    check?.answer === 'infeasible' &&
    (check.is_on_enforcement_list ||
      enforcementPaths.some(
        (file) => check.barred.includes(file) || check.step.includes(file)
      ))
  ) {
    finding.isDirectionPastReach = true;
  }

  return check === undefined || isLeftToFixer(finding, check) ?
      undefined
    : badDirection(context, finding, check);
};
