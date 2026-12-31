/** Calls to the worthiness step and to the evaluator. */
import {z} from 'zod';
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {unfinishedPark} from './audit-stop.js';
import {isHeadMoved} from './head-check.js';
import {readPrompt} from './model.js';
import type {FlowContext} from './state.js';
import {logEvent, UNREAD_TEST_SOURCE} from './state.js';
import {git, parseJson} from './step-helpers.js';
import {snapshotTree} from './tree-check.js';
import {unreadScenario} from './unread-reason.js';
import {
  failureText,
  parseRoutes,
  testOf,
  UNREADABLE_EXIT,
} from './worthiness-route.js';
import type {RouteElement, UnreadTest} from './worthiness-route.js';

export type PruneContext = Pick<
  FlowContext,
  'auditFolder' | 'branch' | 'preAuditHead' | 'root' | 'runFolder' | 'state'
> &
  StepContext;

type PruneResult = {
  /** The recorded file's text, from before the prune when that proved nothing; undefined when it cannot be read. */
  text: string | undefined;
  /**
   * The files whose signals the prune could not read, so whose rows it did not
   * check; undefined when the prune proved nothing about any row.
   */
  unread: readonly string[] | undefined;
};

type StepContext = Pick<FlowContext, 'effects' | 'machineryRoot'>;

export const runWorthinessStep = (
  {effects, machineryRoot}: StepContext,
  verb: string,
  args: readonly string[]
): ProcessResult =>
  effects.run('bash', [
    path.join(machineryRoot, '.gaia/scripts/worthiness-step.sh'),
    verb,
    ...args,
  ]);

/** The run folder's file of recorded test-value rows. */
export const recordedFile = (runFolder: string): string =>
  path.join(runFolder, 'recorded-residuals.jsonl');

// The line a finished prune prints. A step from before this line also exits 0
// after dropping the rows of a file it could not read, so without it an exit
// code proves nothing.
const pruneReportSchema = z.object({unread: z.array(z.string())});

const unreadFiles = (stdout: string): string[] | undefined =>
  pruneReportSchema.safeParse(parseJson(stdout.trim())).data?.unread;

/**
 * Whether the tree can be read as what the run committed: HEAD where the run
 * left it, and no edit that no commit holds.
 */
export const isTreeAsLeft = (context: PruneContext): boolean =>
  !isHeadMoved(context) &&
  git(context, 'diff', '--quiet', 'HEAD').exitCode === 0;

/**
 * Prunes the recorded file against the tree. An unproven prune, or a tree that
 * is not as the run left it (`isTreeAsLeft`), keeps the rows the file held
 * before.
 */
export const pruneRecordedTests = (context: PruneContext): PruneResult => {
  const {effects, root, runFolder} = context;
  const file = recordedFile(runFolder);
  const held = effects.readFile(file);

  if (!isTreeAsLeft(context)) {
    logEvent(context, {kind: 'worthiness-prune-skipped'});

    return {text: held, unread: undefined};
  }

  const {exitCode, stdout} = runWorthinessStep(context, 'prune', [
    '--root',
    root,
    '--run-folder',
    runFolder,
  ]);
  const unread = exitCode === 0 ? unreadFiles(stdout) : undefined;

  if (unread !== undefined) return {text: effects.readFile(file), unread};

  logEvent(context, {
    exitCode,
    kind: 'worthiness-prune-failed',
  });

  if (held === undefined) return {text: effects.readFile(file), unread};

  try {
    if (effects.readFile(file) !== held) effects.writeFile(file, held);
  } catch (error: unknown) {
    logEvent(context, {
      detail: String(error),
      kind: 'worthiness-restore-failed',
    });
  }

  return {text: held, unread};
};

export type RouteContext = Pick<
  FlowContext,
  'auditFolder' | 'effects' | 'machineryRoot' | 'root' | 'runFolder' | 'state'
>;

// The route decides, whatever the fixer said: a file it reads settles its
// finding, and one it still refuses reopens a finding called fixed or disputed.
// A finding left states why its file is refused now.
const keepUnreadTests = (
  {state}: RouteContext,
  unread: readonly UnreadTest[]
): void => {
  const refused = new Map(unread.map((entry) => [entry.file, entry]));

  state.unreadTests = unread;

  for (const finding of state.findings) {
    if (finding.source === UNREAD_TEST_SOURCE) {
      const still = refused.get(finding.file);

      if (still === undefined) finding.outcome = 'fixed';
      else {
        finding.failureScenario = unreadScenario(still);

        if (finding.outcome === 'fixed' || finding.outcome === 'disputed') {
          finding.outcome = 'open';
          delete finding.refutation;
        }
      }
    }
  }
};

export const routeOnce = (
  context: RouteContext
): RouteElement[] | undefined => {
  const routed = runWorthinessStep(context, 'route', [
    '--root',
    context.root,
    '--run-folder',
    context.runFolder,
  ]);
  const parsed = parseRoutes(routed);

  if (parsed === undefined) {
    logEvent(context, {
      exitCode: routed.exitCode,
      kind: 'worthiness-route-failed',
      stderr: routed.stderr.trim(),
    });

    const isAnswered =
      routed.exitCode === 0 || routed.exitCode === UNREADABLE_EXIT;
    const failure =
      isAnswered ?
        "its route step's output did not parse"
      : `its route step exited ${routed.exitCode}`;

    context.state.testValue = {failure};
    context.state.routeFailure =
      (isAnswered ? '' : failureText(routed.stderr)) ||
      `The test value check failed: ${failure}.`;

    return undefined;
  }

  context.state.routeFailure = undefined;
  keepUnreadTests(context, parsed.unread);

  if (parsed.unread.length > 0) {
    logEvent(context, {
      files: parsed.unread,
      kind: 'worthiness-tests-unread',
    });
  }

  return parsed.elements;
};

// Routes whose stored complaint can be asked about again. A `settled` test has
// one too, but its recorded row already tracks it.
const STORED_COMPLAINTS = new Set(['delete', 'file', 'fix']);

// The first parent only, so a change that a merge brought in counts from the merge.
const isFileCommittedSince = (
  context: RouteContext,
  file: string,
  judgedAt: string
): boolean => {
  const {exitCode, stdout} = git(
    context,
    '--literal-pathspecs',
    'log',
    '-1',
    '--first-parent',
    '--format=%ct',
    'HEAD',
    '--',
    file
  );

  return exitCode !== 0 || Number(stdout) * 1000 > Date.parse(judgedAt);
};

/**
 * The run's first route. A run that parked after its fixes left verdicts from
 * before them, so an unsettled complaint older than the last commit to its test's
 * file is asked about again.
 */
export const routeFirst = (context: RouteContext): RouteElement[] | undefined =>
  routeOnce(context)?.map((element) => {
    const {artifact, file, judgedAt, route} = element;

    return (
        STORED_COMPLAINTS.has(route) &&
          !!judgedAt &&
          isFileCommittedSince(context, file, judgedAt)
      ) ?
        {...element, complaint: artifact ?? '', route: 'evaluate'}
      : element;
  });

/** One `step`'s files in the audit folder. */
export const evaluatorFiles = (
  auditFolder: string,
  step: string
): {routeFile: string; verdictFile: string} => ({
  routeFile: path.join(auditFolder, step, 'route.json'),
  verdictFile: path.join(auditFolder, step, 'verdicts.json'),
});

/** The park of an evaluator that edited the tree it only reads. */
export const EVALUATOR_CHANGED_TREE =
  'the worthiness evaluator changed the tree';

/** The evaluator's one call, before its verdicts are recorded. */
export type Evaluated = {evaluated: number; isOk: boolean; step: string};

const testLines = ({complaint, file, fullName}: RouteElement): string =>
  [
    `Test: ${file} › ${fullName}`,
    ...(complaint === undefined ?
      []
    : [`Earlier complaint: ${complaint.replaceAll(/\s+/g, ' ').trim()}`]),
  ].join('\n');

/** Asks the evaluator about each of `elements` routed to it; records nothing. */
export const evaluate = async (
  context: FlowContext,
  elements: readonly RouteElement[],
  step: string
): Promise<Evaluated> => {
  const toEvaluate = elements.filter(({route}) => route === 'evaluate');
  const {routeFile, verdictFile} = evaluatorFiles(context.auditFolder, step);

  context.effects.mkdir(path.dirname(routeFile));
  context.effects.writeFile(routeFile, JSON.stringify(elements));

  // The evaluator writes only its verdict file, outside the tree. An edit or
  // commit it left beside the review would be reviewed as the pull request's.
  const before = snapshotTree(context.effects, context.root, 'no');
  const prompt = readPrompt(context, 'worthiness', {
    TESTS: toEvaluate.map(testLines).join('\n'),
    VERDICT_FILE: verdictFile,
  });
  const result = await context.call({
    agent: 'worthiness-evaluator',
    kind: 'worthiness',
    label: 'Test value check',
    // The verdict file is all it writes, and one the first try left would be
    // recorded as the second's.
    prepareRetry: () => {
      context.effects.run('rm', ['-f', '--', verdictFile]);

      return prompt;
    },
    prompt,
    shape: 'agentWrite',
    step,
  });

  if (snapshotTree(context.effects, context.root, 'no') !== before) {
    throw unfinishedPark(EVALUATOR_CHANGED_TREE);
  }

  return {evaluated: toEvaluate.length, isOk: result.isOk, step};
};

/** Records the evaluator's verdicts in the ledger; returns the step's exit code. */
export const recordVerdicts = (
  context: FlowContext,
  {evaluated, isOk, step}: Evaluated
): number => {
  const {routeFile, verdictFile} = evaluatorFiles(context.auditFolder, step);

  const {exitCode} = runWorthinessStep(context, 'record', [
    '--root',
    context.root,
    '--verdicts',
    verdictFile,
    '--expect',
    routeFile,
  ]);

  logEvent(context, {
    evaluated,
    isEvaluatorOk: isOk,
    kind: 'worthiness-evaluated',
    recordExit: exitCode,
    step,
  });

  return exitCode;
};

/** Keeps what the tests in scope routed to; this run's evaluator was asked about those in `asked`. */
export const keepJudgedTests = (
  {state}: Pick<FlowContext, 'state'>,
  elements: readonly RouteElement[],
  asked: ReadonlySet<string>
): void => {
  const earlier = new Set(
    (state.judgedTests ?? [])
      .filter(({isNewVerdict}) => isNewVerdict)
      .map((judged) => testOf(judged))
  );

  state.judgedTests = elements.map((element) => ({
    ...element,
    isNewVerdict: asked.has(testOf(element)) || earlier.has(testOf(element)),
  }));
};
