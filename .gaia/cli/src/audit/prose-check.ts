import {z} from 'zod';
/**
 * The prose loop: a read-only check of new prose against the criteria and
 * the prose elsewhere that names the same literals, a fix of what it finds,
 * a gate, and a recheck of that fix's hunks, until a check finds nothing. A
 * finding still standing after the last round parks, as does a fix that
 * cannot land: the loop never leaves a finding behind.
 */
import path from 'node:path';
import {runFix} from './fix.js';
import type {FixOutcome} from './fix.js';
import {runGate} from './gate.js';
import {AuditStop, readPrompt} from './model.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {callStep, gitText, parseJson} from './step-helpers.js';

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

const neighboursListSchema = z.object({
  neighbours: z.array(z.unknown()),
  truncated: z.boolean(),
});

/** The source every prose finding carries. */
const PROSE_SOURCE = 'prose-check';

// Each round is a check and, while it finds something, a fix: three checks
// allow two fixes and a recheck of the second.
const MAXIMUM_PROSE_ROUNDS = 3;

/** The checks left to spend, shared by every loop run that is handed it. */
export type ProseBudget = {checksLeft: number};

export const proseBudget = (): ProseBudget => ({
  checksLeft: MAXIMUM_PROSE_ROUNDS,
});

const NEIGHBOURS_TIMEOUT_SECONDS = 120;

// Wider than the lister's own defaults: a widely referenced name is the one a
// rename leaves stale in the most places.
const NEIGHBOURS_MAXIMUM_FILES = '100';
const NEIGHBOURS_MAXIMUM_LINES = '2000';

// A prose finding is the wrong sentence itself, not polish the fixer may
// decline, and its repair is that sentence alone.
const PROSE_DIRECTION =
  'A prose finding: the sentence is the defect. Make the replacement its failure_mode gives, editing only that text or the neighbouring prose it contradicts; change no code.';

/** The steps the check orders; vitest swaps in fakes. */
type ProseCheckSteps = {runFix: typeof runFix; runGate: typeof runGate};

const proseCheckSteps: ProseCheckSteps = {runFix, runGate};

// A check that could not run is shown, never read as finding nothing.
const unchecked = (context: FlowContext, why: string): void => {
  context.state.leftovers.push({
    class: 'audit-prose-unchecked',
    line: 0,
    path: '-',
    summary: `the prose check ${why}`,
  });
  logEvent(context, {kind: 'prose-check-failed', why});
};

/** A park whose reason fits the record's one-line field. */
const park = (reason: string): AuditStop =>
  new AuditStop('parked', reason.slice(0, 300));

// A neighbours list that misses lines is shown, once per run, so a check over
// it never reads as having read every one.
const recordPartialNeighbours = (
  context: FlowContext,
  kind: 'prose-neighbours-missing' | 'prose-neighbours-truncated',
  summary: string
): void => {
  const {leftovers} = context.state;

  logEvent(context, {kind});

  if (leftovers.some((leftover) => leftover.class === `audit-${kind}`)) return;

  leftovers.push({class: `audit-${kind}`, line: 0, path: '-', summary});
};

/**
 * Writes the neighbours of `range` (prose elsewhere naming its literals) for
 * the check; the file lists none when the merge base has no lister, which is
 * recorded as a leftover, as is a truncated list. A lister that fails, or
 * whose answer is not a whole list, parks: a check without the neighbours it
 * should read would pass prose that contradicts them.
 */
const writeNeighbours = (
  context: FlowContext,
  range: string,
  step: string
): string => {
  const file = path.join(context.auditFolder, `${step}-neighbours.json`);
  const lister = path.join(
    context.machineryRoot,
    '.gaia/scripts/prose-neighbours.mjs'
  );

  if (context.effects.readFile(lister) === undefined) {
    context.effects.writeFile(file, '{"neighbours": []}\n');
    recordPartialNeighbours(
      context,
      'prose-neighbours-missing',
      'the prose check read no neighbouring prose: the merge base has no lister'
    );

    return file;
  }

  const listed = context.effects.run(
    'node',
    [
      lister,
      '--root',
      context.root,
      '--range',
      range,
      '--max-df',
      NEIGHBOURS_MAXIMUM_FILES,
      '--max-lines',
      NEIGHBOURS_MAXIMUM_LINES,
    ],
    {timeoutSeconds: NEIGHBOURS_TIMEOUT_SECONDS}
  );

  if (listed.exitCode !== 0) {
    logEvent(context, {
      exitCode: listed.exitCode,
      kind: 'prose-neighbours-failed',
      step,
    });

    throw park(
      `the prose neighbours lister failed (exit ${listed.exitCode}) on ${range}, so the prose check cannot read the prose its change could contradict`
    );
  }

  const answer = neighboursListSchema.safeParse(parseJson(listed.stdout));

  if (!answer.success) {
    logEvent(context, {
      exitCode: listed.exitCode,
      kind: 'prose-neighbours-failed',
      step,
    });

    throw park(
      `the prose neighbours lister did not answer with a list on ${range}, so the prose check cannot read the prose its change could contradict`
    );
  }

  context.effects.writeFile(file, listed.stdout);

  if (answer.data.truncated) {
    recordPartialNeighbours(
      context,
      'prose-neighbours-truncated',
      `the prose check read a truncated neighbours list for ${range}`
    );
  }

  return file;
};

type Checked = {found: Finding[]; neighboursFile: string};

/**
 * One check of `range`. A call with no answer it can parse parks, as does a
 * merge base with no prompt, since a clean verdict would then publish on prose
 * no check read.
 */
const check = async (
  context: FlowContext,
  range: string,
  step: string
): Promise<Checked> => {
  // The machinery comes from the merge base, and a branch cut before the
  // check shipped has no prompt for it.
  const prompt = path.join(
    context.machineryRoot,
    '.gaia/audit/prompts/prose-check.md'
  );

  if (context.effects.readFile(prompt) === undefined) {
    const why = `has no prompt at the merge base; ${range} is unchecked`;

    unchecked(context, why);

    throw park(`the prose check ${why}`);
  }

  const neighboursFile = writeNeighbours(context, range, step);
  const result = await callStep(context, {
    jsonSchema: PROSE_CHECK_OUTPUT_SCHEMA,
    kind: 'prose-check',
    label: 'Prose check',
    model: 'opus',
    prompt: readPrompt(context, 'prose-check', {
      NEIGHBOURS_FILE: neighboursFile,
      RANGE: range,
    }),
    shape: 'readOnly',
    step,
  });
  const parsed = proseOutputSchema.safeParse(result.structured);

  if (!parsed.success) {
    const why = `did not answer on ${range}`;

    unchecked(context, why);

    throw park(`the prose check ${why}`);
  }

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

  for (const finding of found) finding.direction = PROSE_DIRECTION;

  logEvent(context, {findings: found.length, kind: 'prose-check', range, step});

  return {found, neighboursFile};
};

/**
 * Why a prose fix that committed nothing parks the run. The reason is
 * published, so a guard's detail, which can name a diverted security
 * finding's file, stays in the local event the abandoned fix logged.
 */
const uncommittedReason = ({abandoned}: FixOutcome): string => {
  if (abandoned?.guard?.kind === 'needs-code') {
    return 'the prose fix needs a code change';
  }

  if (abandoned?.guard?.kind === 'unoffered-machinery') {
    return 'the prose fix touches a path no specialist audit was offered for';
  }

  return abandoned === undefined ?
      'the prose fix committed nothing'
    : `the prose fix committed nothing: ${abandoned.shownReason}`;
};

type ProseLoop = {
  budget: ProseBudget;
  /** Runs after each committed fix; throws to park. */
  gate: (fix: FixOutcome, step: string) => Promise<void>;
  /** What the first check reads, as `git diff` takes it. */
  range: string;
  stem: string;
};

/**
 * Checks `range`, then fixes, gates and rechecks each fix's hunks until a
 * check finds nothing. Returns the fixes' combined span, undefined when none
 * committed; parks on a fix that commits nothing, a fix that leaves one of its
 * findings neither fixed nor refuted, a finding left after the last round, or a
 * budget with no check left to read the range.
 */
const proseLoop = async (
  context: FlowContext,
  {budget, gate, range: firstRange, stem}: ProseLoop,
  steps: Pick<ProseCheckSteps, 'runFix'> = proseCheckSteps
): Promise<FixOutcome | undefined> => {
  let range = firstRange;
  let span: FixOutcome | undefined;

  if (budget.checksLeft === 0) {
    throw park(
      `the prose check has none of its ${MAXIMUM_PROSE_ROUNDS} rounds left to read ${range}`
    );
  }

  let round = 0;

  while (budget.checksLeft > 0) {
    round += 1;
    const step = round === 1 ? stem : `${stem}-recheck-${round - 1}`;

    budget.checksLeft -= 1;
    // eslint-disable-next-line no-await-in-loop -- each check reads the fix the previous round committed
    const {found, neighboursFile} = await check(context, range, step);

    if (found.length === 0) return span;

    if (budget.checksLeft === 0) {
      throw park(
        `the prose check still found ${found.length} after ${MAXIMUM_PROSE_ROUNDS} rounds: ${found[0]?.summary ?? ''}`
      );
    }

    // eslint-disable-next-line no-await-in-loop -- the fix repairs what this round's check found
    const fix = await steps.runFix(
      {...context, neighboursFile},
      'prose',
      found
    );

    if (!fix.isCommitted) throw park(uncommittedReason(fix));

    // eslint-disable-next-line no-await-in-loop -- the gate reads the fix just committed
    await gate(fix, `final-${step}`);

    // The recheck reads only the fix's hunks, so a finding the fix left would
    // never be seen again.
    const left = found.filter(
      ({outcome}) => outcome !== 'fixed' && outcome !== 'refuted'
    );

    if (left.length > 0) {
      throw park(
        `the prose fix left ${left.length} unfixed: ${left[0]?.summary ?? ''}`
      );
    }

    span =
      span === undefined ? fix : (
        {
          ...fix,
          before: span.before,
          heldOut: [...span.heldOut, ...fix.heldOut],
        }
      );
    range = `${fix.before}..${fix.after}`;
  }

  return span;
};

/**
 * The in-run prose loop over what the driver committed since `since`, gated
 * by the final tier, since a prose fix can reword text an end-to-end test or
 * the build reads. Returns the fixes' span, which the specialist flow reviews.
 */
export const runProseCheck = async (
  context: FlowContext,
  since: string,
  steps: ProseCheckSteps = proseCheckSteps
): Promise<FixOutcome | undefined> => {
  const head = gitText(context, 'rev-parse', 'HEAD');

  if (head === since) return undefined;

  return proseLoop(
    context,
    {
      budget: context.proseBudget ?? proseBudget(),
      gate: async (_fix, step) => {
        const gate = await steps.runGate(context, 'final', step);

        if (!gate.isPassing) {
          throw park(`final gate: ${gate.failedStep ?? 'unknown'}`);
        }
      },
      range: `${since}..${head}`,
      stem: `prose-check-${since.slice(0, 9)}`,
    },
    steps
  );
};
