/**
 * The worthiness pass: one pass after the final gate and before the CI wait,
 * over the tests in scope in the test files the pull request changed. Verdicts
 * are recorded only. A `fix` or
 * `delete` becomes a leftover for `/gaia-residue`, never an edit, and the
 * merge-time presence check stays the independent second gate.
 */
import {z} from 'zod';
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {unfinishedPark} from './audit-stop.js';
import {isHeadMoved} from './head-check.js';
import {readPrompt} from './model.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git, parseJson} from './step-helpers.js';
import {snapshotTree} from './tree-check.js';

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

const runWorthinessStep = (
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
 * Prunes the recorded file against the tree. An unproven prune, a tree that
 * holds an edit no commit does, or a HEAD the run did not leave keeps the rows
 * the file held before.
 */
export const pruneRecordedTests = (context: PruneContext): PruneResult => {
  const {effects, root, runFolder} = context;
  const file = recordedFile(runFolder);
  const held = effects.readFile(file);

  if (
    isHeadMoved(context) ||
    git(context, 'diff', '--quiet', 'HEAD').exitCode !== 0
  ) {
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

type RouteElement = {
  artifact: null | string;
  file: string;
  firstLine: number;
  fullName: string;
  route: string;
  signal: string;
};

// Routes the pass has nothing more to do with: a verdict that keeps the test,
// a test already settled, and one still waiting for the evaluator.
const QUIET_ROUTES = new Set(['evaluate', 'keep', 'settled']);

const testOf = ({file, fullName, signal}: RouteElement): string =>
  JSON.stringify([file, fullName, signal]);

const isRouteElement = (value: unknown): value is RouteElement => {
  if (value === null || typeof value !== 'object') return false;

  const element = value as Record<string, unknown>;

  return (
    typeof element.file === 'string' &&
    typeof element.fullName === 'string' &&
    typeof element.route === 'string'
  );
};

const parseRoutes = (text: string): RouteElement[] | undefined => {
  try {
    const parsed: unknown = JSON.parse(text === '' ? '[]' : text);

    return Array.isArray(parsed) ? parsed.filter(isRouteElement) : undefined;
  } catch {
    return undefined;
  }
};

const routeOnce = (context: FlowContext): RouteElement[] | undefined => {
  const routed = runWorthinessStep(context, 'route', [
    '--root',
    context.root,
    '--run-folder',
    context.runFolder,
  ]);
  const elements =
    routed.exitCode === 0 ? parseRoutes(routed.stdout) : undefined;

  if (elements === undefined) {
    // The step's stderr can name a changed test, so only the run log has it.
    logEvent(context, {
      exitCode: routed.exitCode,
      kind: 'worthiness-route-failed',
      stderr: routed.stderr.trim().slice(-200),
    });
    context.state.testValue = {
      failure:
        routed.exitCode === 0 ?
          "its route step's output did not parse"
        : `its route step exited ${routed.exitCode}`,
    };
  }

  return elements;
};

const evaluate = async (
  context: FlowContext,
  elements: readonly RouteElement[]
): Promise<void> => {
  const toEvaluate = elements.filter(({route}) => route === 'evaluate');
  const folder = path.join(context.auditFolder, 'worthiness');
  const routeFile = path.join(folder, 'route.json');
  const verdictFile = path.join(folder, 'verdicts.json');

  context.effects.mkdir(folder);
  context.effects.writeFile(routeFile, JSON.stringify(elements));

  // The evaluator writes only its verdict file, outside the tree, and runs
  // after the final gate: an edit or commit it left would publish unchecked.
  const before = snapshotTree(context.effects, context.root, 'no');
  const prompt = readPrompt(context, 'worthiness', {
    TESTS: toEvaluate
      .map(({file, fullName}) => `Test: ${file} › ${fullName}`)
      .join('\n'),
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
    step: 'worthiness',
  });

  if (snapshotTree(context.effects, context.root, 'no') !== before) {
    throw unfinishedPark('the worthiness evaluator changed the tree');
  }

  const recorded = runWorthinessStep(context, 'record', [
    '--root',
    context.root,
    '--verdicts',
    verdictFile,
    '--expect',
    routeFile,
  ]);

  logEvent(context, {
    evaluated: toEvaluate.length,
    isEvaluatorOk: result.isOk,
    kind: 'worthiness-evaluated',
    recordExit: recorded.exitCode,
  });

  if (!result.isOk || recorded.exitCode !== 0) {
    context.state.tests.push(
      `The test value check's evaluator ${result.isOk ? 'answered' : 'failed'} and its record step exited ${recorded.exitCode}.`
    );
  }
};

const settleAsLeftover = (
  context: FlowContext,
  element: RouteElement,
  raisedAt: string | undefined
): void => {
  const reason = element.artifact ?? element.route;
  const firstLine = element.firstLine > 0 ? element.firstLine : 1;

  runWorthinessStep(context, 'settle', [
    '--run-folder',
    context.runFolder,
    '--file',
    element.file,
    '--full-name',
    element.fullName,
    '--signal',
    element.signal,
    '--as',
    'residual',
    '--first-line',
    String(firstLine),
    '--reason',
    reason,
  ]);
  context.state.leftovers.push({
    class: `worthiness/${element.route}`,
    line: firstLine,
    path: element.file,
    ...(raisedAt === undefined ? {} : {raisedAt}),
    summary: `${element.fullName}: ${reason}`,
    test: {fullName: element.fullName, signal: element.signal},
  });
};

const judgeTests = async (context: FlowContext): Promise<void> => {
  let elements = routeOnce(context);

  if (elements === undefined) return;

  const unstored = new Set<string>();

  if (elements.some(({route}) => route === 'evaluate')) {
    for (const element of elements) {
      if (element.route === 'evaluate') unstored.add(testOf(element));
    }

    await evaluate(context, elements);
    elements = routeOnce(context);

    // routeOnce has recorded the failure; overwriting it with a count would
    // say no test needed checking while the evaluated ones went unjudged.
    if (elements === undefined) return;
  }

  context.state.judgedTests = elements.map((element) => ({
    ...element,
    isNewVerdict: unstored.has(testOf(element)),
  }));

  const pending = elements.filter(({route}) => !QUIET_ROUTES.has(route));
  // Still `evaluate` after the evaluator ran: it gave no verdict for these.
  const unjudged = elements.filter(({route}) => route === 'evaluate').length;

  const head = git(context, 'rev-parse', 'HEAD');
  const raisedAt = head.exitCode === 0 ? head.stdout.trim() : undefined;

  for (const element of pending) settleAsLeftover(context, element, raisedAt);

  context.state.testValue = {
    checked: elements.length - unjudged,
    recorded: pending.length,
    ...(unjudged > 0 ? {unjudged} : {}),
  };
  logEvent(context, {
    kind: 'worthiness',
    leftovers: pending.length,
    routed: elements.length,
  });
};

/** Runs the one worthiness pass; a script that cannot answer is recorded, never parked. */
export const runWorthiness = async (context: FlowContext): Promise<void> => {
  // First, so each row sits at its test's current line before settle writes
  // beside it; the rows themselves are read back as the run publishes.
  pruneRecordedTests(context);
  await judgeTests(context);
};
