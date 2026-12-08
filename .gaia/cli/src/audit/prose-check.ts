import {z} from 'zod';
/**
 * The prose check: one read-only call over the prose the driver's own fix
 * commits wrote, one fix of what it finds, and one recheck of that fix's
 * hunks. A finding still standing is a Minor, which the leftovers record for
 * a person; no finding parks. A fix that commits lands after the final gate,
 * so the final tier runs again over it and a failure there parks.
 */
import path from 'node:path';
import {runFix} from './fix.js';
import type {FixOutcome} from './fix.js';
import {runGate} from './gate.js';
import {AuditStop, readPrompt} from './model.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep, gitText} from './step-helpers.js';

const proseOutputSchema = z.object({
  findings: z.array(
    z.object({
      criterion: z.string(),
      file: z.string(),
      fix: z.string(),
      line: z.number().int(),
      text: z.string(),
    })
  ),
});

const PROSE_CHECK_OUTPUT_SCHEMA = z.toJSONSchema(proseOutputSchema);

/** The source every prose finding carries. */
const PROSE_SOURCE = 'prose-check';

/** The steps the check orders; vitest swaps in fakes. */
type ProseCheckSteps = {runFix: typeof runFix; runGate: typeof runGate};

const proseCheckSteps: ProseCheckSteps = {runFix, runGate};

// A check that could not run is shown, never read as finding nothing.
const unchecked = (context: FlowContext, why: string): Finding[] => {
  context.state.leftovers.push({
    class: 'audit-prose-unchecked',
    line: 0,
    path: '-',
    summary: `the prose check ${why}`,
  });
  logEvent(context, {kind: 'prose-check-failed', why});

  return [];
};

const check = async (
  context: FlowContext,
  range: string,
  step: string
): Promise<Finding[]> => {
  // The machinery comes from the merge base, and a branch cut before the
  // check shipped has no prompt for it.
  const prompt = path.join(
    context.machineryRoot,
    '.gaia/audit/prompts/prose-check.md'
  );

  if (context.effects.readFile(prompt) === undefined) {
    return unchecked(
      context,
      `has no prompt at the merge base; ${range} is unchecked`
    );
  }

  const result = await callStep(context, {
    jsonSchema: PROSE_CHECK_OUTPUT_SCHEMA,
    kind: 'prose-check',
    label: 'Prose check',
    model: 'opus',
    prompt: readPrompt(context, 'prose-check', {RANGE: range}),
    shape: 'readOnly',
    step,
  });
  const parsed = proseOutputSchema.safeParse(result.structured);

  if (!parsed.success) return unchecked(context, `did not answer on ${range}`);

  // Named as prose on a driver hunk, so a person's own prose pass finds it.
  const found = addFindings(
    context,
    PROSE_SOURCE,
    parsed.data.findings.map(({criterion, file, fix, line, text}) => ({
      category: 'prose',
      failure_scenario: `fix: ${fix}`,
      file,
      line,
      severity: 'Minor',
      summary: `prose on a driver hunk (${criterion}): "${text}"`,
    }))
  );

  logEvent(context, {findings: found.length, kind: 'prose-check', range, step});

  return found;
};

/**
 * Checks the prose the driver committed since `since`, fixes it once, and
 * rechecks the fix once. Nothing to check when the driver committed nothing.
 * Returns the fix when it committed, which the specialist flow reviews.
 */
export const runProseCheck = async (
  context: FlowContext,
  since: string,
  steps: ProseCheckSteps = proseCheckSteps
): Promise<FixOutcome | undefined> => {
  const head = gitText(context, 'rev-parse', 'HEAD');

  if (head === since) return undefined;

  const stem = `prose-check-${since.slice(0, 9)}`;
  const found = await check(context, `${since}..${head}`, stem);

  if (found.length === 0) return undefined;

  const fix = await steps.runFix(context, 'prose', found);

  if (!fix.isCommitted) return undefined;

  // A prose fix can reword text an end-to-end test or the build reads.
  const gate = await steps.runGate(context, 'final', `final-${stem}`);

  if (!gate.isPassing) {
    throw new AuditStop(
      'parked',
      `final gate: ${gate.failedStep ?? 'unknown'}`
    );
  }

  await check(context, `${fix.before}..${fix.after}`, `${stem}-recheck`);

  return fix;
};
