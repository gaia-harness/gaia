import {z} from 'zod';
/**
 * The prose loop: a read-only check of new prose against the criteria and
 * the prose elsewhere that names the same literals, a fix of what it finds,
 * a gate, and a recheck of that fix's hunks, until a check finds nothing. A
 * finding a fix left standing is recorded for a person.
 */
import path from 'node:path';
import {PROSE_CHECK_PREFIX} from '../residue/left-row.js';
import {AuditStop, unfinishedPark} from './audit-stop.js';
import {RE_REPORTED_NOTE} from './finding-notes.js';
import {runFix} from './fix.js';
import type {FixOutcome} from './fix.js';
import {runGate} from './gate.js';
import {readPrompt} from './model.js';
import {listNeighbours} from './neighbours.js';
import {withWordingRepair} from './prompt-parts.js';
import {
  FIX_COMMITTED_NOTHING,
  foldRepeats,
  NO_FIX_LANDED,
} from './prose-repeats.js';
import {PROSE_CRITERIA, proseSummary} from './prose-summary.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, PROSE_SOURCE} from './state.js';
import {callStep, gitText} from './step-helpers.js';

const proseOutputSchema = z.object({
  findings: z.array(
    z.object({
      criterion: z.literal(PROSE_CRITERIA),
      file: z.string(),
      fix: z.string(),
      line: z.number().int(),
      text: z.string(),
    })
  ),
});

const PROSE_CHECK_OUTPUT_SCHEMA = z.toJSONSchema(proseOutputSchema);

// Each round is a check and, while it finds something, a fix: three checks
// allow two fixes and a recheck of the second.
const MAXIMUM_PROSE_ROUNDS = 3;

/** The checks left to spend, shared by every loop run that is handed it. */
export type ProseBudget = {checksLeft: number};

export const proseBudget = (): ProseBudget => ({
  checksLeft: MAXIMUM_PROSE_ROUNDS,
});

// A prose finding is the wrong sentence itself, not polish the fixer may
// decline, and its repair is that sentence alone.
const proseDirection = (fix: string): string =>
  `A prose finding: the sentence is the defect. ${
    fix.trim() === '' ?
      'Delete that text, and nothing else but what the deletion leaves dangling; change no code.'
    : `Make this replacement, editing only that text or the neighbouring prose it contradicts; change no code: ${fix}`
  }`;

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

// The record's reason is a one-line field.
const REASON_LIMIT = 300;

/** The prose check could not finish. */
const park = (reason: string): AuditStop =>
  unfinishedPark(reason.slice(0, REASON_LIMIT));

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
 * Writes the neighbours of `range` for the check; the file lists none when the
 * merge base has no lister, which is recorded as a leftover, as is a truncated
 * list. A lister that fails, or whose answer is not a whole list, parks: a
 * check without the neighbours it should read would pass prose that
 * contradicts them.
 */
const writeNeighbours = async (
  context: FlowContext,
  range: string,
  step: string
): Promise<string> => {
  const listed = await listNeighbours(context, range, {step});

  if (listed.kind === 'failed' || listed.kind === 'unreadable') {
    const how =
      listed.kind === 'failed' ?
        `failed (exit ${listed.exitCode})`
      : 'did not answer with a list';

    throw park(
      `the prose neighbours lister ${how} on ${range}, so the prose check cannot read the prose its change could contradict`
    );
  }

  if (listed.kind === 'missing') {
    recordPartialNeighbours(
      context,
      'prose-neighbours-missing',
      'the prose check read no neighbouring prose: the merge base has no lister'
    );
  } else if (listed.isTruncated) {
    recordPartialNeighbours(
      context,
      'prose-neighbours-truncated',
      `the prose check read a truncated neighbours list for ${range}`
    );
  }

  return listed.file;
};

/** What a check answered, before any of it is recorded. */
export type ProseAnswer = {
  neighboursFile: string;
  range: string;
  reported: z.infer<typeof proseOutputSchema>['findings'];
  step: string;
};

/** One check of a range. */
export type ProseCall = {
  /** What it reads, as `git diff` takes it. */
  range: string;
  step: string;
};

/**
 * One check of `range`, which records no finding. A call with no answer it can
 * parse parks, as does a merge base with no prompt, since a clean verdict would
 * then publish on prose no check read.
 */
export const readProse = async (
  context: FlowContext,
  {range, step}: ProseCall
): Promise<ProseAnswer> => {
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

  const neighboursFile = await writeNeighbours(context, range, step);
  const result = await callStep(context, {
    jsonSchema: PROSE_CHECK_OUTPUT_SCHEMA,
    kind: 'prose-check',
    label: 'Prose check',
    model: 'opus',
    prompt: withWordingRepair(
      context,
      readPrompt(context, 'prose-check', {
        NEIGHBOURS_FILE: neighboursFile,
        RANGE: range,
      })
    ),
    shape: 'readOnly',
    step,
  });
  const parsed = proseOutputSchema.safeParse(result.structured);

  if (!parsed.success) {
    const why = `did not answer on ${range}`;

    unchecked(context, why);

    throw park(`the prose check ${why}`);
  }

  return {neighboursFile, range, reported: parsed.data.findings, step};
};

/**
 * Adds a check's findings to the audit's state and logs their count, less each
 * that repeats one a fix of this run already left.
 */
export const recordProse = (
  context: FlowContext,
  {range, reported: answered, step}: ProseAnswer
): Finding[] => {
  const reported = answered.map(({criterion, file, fix, line, text}) => ({
    entry: {
      category: 'prose',
      failure_scenario: '',
      file,
      line,
      severity: 'Minor',
      summary: proseSummary({criterion, fix, text}),
    },
    fix,
  }));
  const fixBySummary = new Map(
    reported.map(({entry, fix}) => [entry.summary, fix])
  );
  const found =
    reported.length === 0 ?
      []
    : foldRepeats(
        context,
        addFindings(
          context,
          PROSE_SOURCE,
          reported.map(({entry}) => entry)
        )
      );

  for (const finding of found) {
    finding.direction = proseDirection(
      fixBySummary.get(finding.summary) ?? finding.summary
    );
  }

  logEvent(context, {findings: found.length, kind: 'prose-check', range, step});

  return found;
};

/**
 * Records what a prose fix left: after one fix attempt a finding is recorded
 * for a person instead of parking here. A whole-branch wording run then parks
 * on a false one (`parkOnFalseWording`).
 */
export const recordLeft = (
  context: FlowContext,
  found: readonly Finding[],
  why: string
): void => {
  const left = found.filter(({outcome}) => outcome === 'open');

  for (const finding of left) {
    finding.outcome = 'recorded';
    finding.notes.push(`${PROSE_CHECK_PREFIX}: recorded, ${why}`);
  }

  if (left.length > 0) {
    logEvent(context, {count: left.length, kind: 'prose-recorded', why});
  }
};

/**
 * `recordLeft` for what a fix review left open: one its fix review reopened had
 * a fix, so only the others are free to be fixed by a later check.
 */
export const recordLeftAfterReview = (
  context: FlowContext,
  found: readonly Finding[]
): void => {
  const reopened = found.filter(({notes}) => notes.includes(RE_REPORTED_NOTE));

  recordLeft(context, reopened, 'its fix left it');
  recordLeft(context, found, NO_FIX_LANDED);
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
 * committed. A finding a fix left, or one the last check finds on a fix's
 * hunks, is recorded; a loop whose first check is the last still fixes what it
 * finds. A fix that changed approved wording parks inside `runFix`, and a
 * budget with no check left to read the range parks here.
 */
const proseLoop = async (
  context: FlowContext,
  {budget, gate, range: firstRange, stem}: ProseLoop,
  steps: Pick<ProseCheckSteps, 'runFix'> = proseCheckSteps
): Promise<FixOutcome | undefined> => {
  let range = firstRange;
  let span: FixOutcome | undefined;

  if (budget.checksLeft === 0) {
    throw park(`the prose check has no rounds left to read ${range}`);
  }

  let round = 0;

  while (budget.checksLeft > 0) {
    round += 1;
    const step = round === 1 ? stem : `${stem}-recheck-${round - 1}`;

    budget.checksLeft -= 1;
    // eslint-disable-next-line no-await-in-loop -- each check reads the fix the previous round committed
    const answer = await readProse(context, {range, step});
    const found = recordProse(context, answer);

    if (found.length === 0) return span;

    // A later round reads only what a prose fix wrote, so its findings have
    // had their attempt; a first round's have not, even on the last check.
    if (budget.checksLeft === 0 && round > 1) {
      recordLeft(context, found, 'still found on the last prose check');

      return span;
    }

    // eslint-disable-next-line no-await-in-loop -- the fix repairs what this round's check found
    const fix = await steps.runFix(
      {...context, neighboursFile: answer.neighboursFile},
      'prose',
      found
    );

    if (!fix.isCommitted) {
      recordLeft(context, found, FIX_COMMITTED_NOTHING);

      return span;
    }

    // eslint-disable-next-line no-await-in-loop -- the gate reads the fix just committed
    await gate(fix, `final-${step}`);

    // The recheck reads only the fix's hunks, so a finding the fix left is
    // settled now or never seen again.
    recordLeft(context, found, 'its fix left it');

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
 * Whether this run checks wording apart from its review: a person asked for it,
 * or that check is the run's only review.
 */
export const isWordingChecked = ({
  isWordingAsked,
  state,
}: Pick<FlowContext, 'isWordingAsked' | 'state'>): boolean =>
  isWordingAsked === true || state.tier?.tier === 'prose';

/**
 * The in-run prose loop over the commits since `since`, the driver's own or, on
 * the prose tier, the pull request's, gated by the final tier, since a prose
 * fix can reword text an end-to-end test or the build reads. Returns the fixes'
 * span; `proseCheck` sends it to a fix review. Does nothing in a run that
 * checks no wording (`isWordingChecked`).
 */
export const runProseCheck = async (
  context: FlowContext,
  since: string,
  steps: ProseCheckSteps = proseCheckSteps
): Promise<FixOutcome | undefined> => {
  if (!isWordingChecked(context)) return undefined;

  const head = gitText(context, 'rev-parse', 'HEAD');

  if (head === since) return undefined;

  return proseLoop(
    context,
    {
      budget: context.proseBudget ?? proseBudget(),
      gate: async (_fix, step) => {
        const gate = await steps.runGate(context, 'final', step);

        if (!gate.isPassing) {
          throw new AuditStop(
            'parked',
            `final gate: ${gate.failedStep ?? 'unknown'}`.slice(0, REASON_LIMIT)
          );
        }
      },
      range: `${since}..${head}`,
      stem: `prose-check-${since.slice(0, 9)}`,
    },
    steps
  );
};
