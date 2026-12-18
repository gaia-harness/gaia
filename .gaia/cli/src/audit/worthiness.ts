/**
 * The worthiness pass: one pass after the audit's last commit, over the tests
 * the audit's own change touched. Verdicts are recorded only. A `fix` or
 * `delete` becomes a leftover for `/gaia-residue`, never an edit, and the
 * merge-time presence check stays the independent second gate.
 */
import path from 'node:path';
import {AuditStop, readPrompt, snapshotTree} from './model.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {recoverRecordedTests} from './worthiness-recorded.js';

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

const stepScript = (context: FlowContext): string =>
  path.join(context.machineryRoot, '.gaia/scripts/worthiness-step.sh');

const runStep = (
  context: FlowContext,
  verb: string,
  args: readonly string[]
): ReturnType<FlowContext['effects']['run']> =>
  context.effects.run('bash', [stepScript(context), verb, ...args]);

const routeOnce = (context: FlowContext): RouteElement[] | undefined => {
  const routed = runStep(context, 'route', [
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
  const result = await context.call({
    agent: 'worthiness-evaluator',
    kind: 'worthiness',
    label: 'Test value check',
    prompt: readPrompt(context, 'worthiness', {
      TESTS: toEvaluate
        .map(({file, fullName}) => `Test: ${file} › ${fullName}`)
        .join('\n'),
      VERDICT_FILE: verdictFile,
    }),
    shape: 'agentWrite',
    step: 'worthiness',
  });

  if (snapshotTree(context.effects, context.root, 'no') !== before) {
    throw new AuditStop('parked', 'the worthiness evaluator changed the tree');
  }

  const recorded = runStep(context, 'record', [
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
  element: RouteElement
): void => {
  const reason = element.artifact ?? element.route;
  const firstLine = element.firstLine > 0 ? element.firstLine : 1;

  runStep(context, 'settle', [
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
    summary: `${element.fullName}: ${reason}`,
  });
};

const judgeTests = async (context: FlowContext): Promise<void> => {
  let elements = routeOnce(context);

  if (elements === undefined) return;

  if (elements.some(({route}) => route === 'evaluate')) {
    await evaluate(context, elements);
    elements = routeOnce(context);

    // routeOnce has recorded the failure; overwriting it with a count would
    // say no test needed checking while the evaluated ones went unjudged.
    if (elements === undefined) return;
  }

  const pending = elements.filter(({route}) => !QUIET_ROUTES.has(route));
  // Still `evaluate` after the evaluator ran: it gave no verdict for these.
  const unjudged = elements.filter(({route}) => route === 'evaluate').length;

  for (const element of pending) settleAsLeftover(context, element);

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
  const pruned = runStep(context, 'prune', [
    '--root',
    context.root,
    '--run-folder',
    context.runFolder,
  ]);

  await judgeTests(context);

  // Unpruned, the file can still list a test this run deleted or rewrote.
  if (pruned.exitCode === 0) recoverRecordedTests(context);
  else {
    logEvent(context, {
      exitCode: pruned.exitCode,
      kind: 'worthiness-prune-failed',
    });
  }
};
