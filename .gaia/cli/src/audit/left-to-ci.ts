/* eslint-disable max-lines -- gaia-line-limit: this file is due a split */
// gaia-line-limit: exempt until this file is split
/**
 * Which checks the audit leaves to CI. It leaves one only when it can tell that
 * a required check of the pull request runs the same command on the commit the
 * audit pushes, since the run then waits for that check and takes a failure as a
 * finding. Whatever it cannot tell keeps the local run.
 */
import {load as parseYaml} from 'js-yaml';
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {
  asList,
  isStartedByPullRequest,
  readBaseBranch,
  readRequiredNames,
} from './ci-required.js';
import type {PullRequestTarget} from './ci-required.js';
import {selectCodeChanges} from './comment-only.js';
import {isSubsetOfSuite} from './commit-checks.js';
import {changedPaths as tierPaths} from './gate-changes.js';
import {changedPaths} from './path-classes.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git, isRecord, parseJson, showAt} from './step-helpers.js';

const WORKFLOW_FOLDER = '.github/workflows/';

// CI's own filter runs the app's checks for a change in these folders. It also
// counts a few files outside them, which this does not try to follow.
const MEMBER_FOLDER = /^(?:apps|packages)\/[^/]+(?=\/)/;

// CI skips its suite for a dependency update that changes nothing but manifests.
const MANIFEST = /(?:^|\/)(?:package\.json|gaia\.package\.json)$/;

type Job = {
  /**
   * The needed jobs this one stands for: it runs whatever they concluded and
   * reads their result. Any other needed job's failure leaves this one skipped,
   * which the CI wait reads as passed, or unnoticed.
   */
  follows: readonly string[];
  id: string;
  isBlocking: boolean;
  name: string;
  /**
   * Each step's whole `run` text, for the steps that run at the repository root
   * and whose failure fails the job. A job a failed needed job skips stands for
   * no `pnpm` command, which every check left to CI is.
   */
  runs: readonly string[];
};

// The terms certain to hold on a pull request.
const CERTAIN_TERM =
  /^(?:true|always\(\)|!\s*cancelled\(\)|github\.event_name\s*==\s*'pull_request')$/;

// For a suite step or its job, a matrix or step-output test is also taken as
// open: it is one leg's or one change's gate. A skipped step leaves its job
// green, so any other term is unknown.
const OPEN_TERM =
  /^(?:matrix\.[\w-]+\s*==\s*'[^']*'|steps\.[\w-]+\.outputs\.[\w-]+(?:\s*[!=]=\s*'[^']*')?)$/;

const isCertainTerm = (term: string): boolean => CERTAIN_TERM.test(term);

const isHoldingTerm = (term: string): boolean =>
  isCertainTerm(term) || OPEN_TERM.test(term);

// The parts of `expression` that `operator` joins outside every parenthesis.
const splitOutside = (expression: string, operator: string): string[] => {
  const parts: string[] = [];
  let part = '';
  let depth = 0;

  for (const token of expression.split(/(\(|\)|&&|\|\|)/)) {
    if (token === '(') depth += 1;
    if (token === ')') depth -= 1;

    if (token === operator && depth === 0) {
      parts.push(part.trim());
      part = '';
    } else {
      part += token;
    }
  }

  return [...parts, part.trim()];
};

const isHolding = (
  expression: string,
  isTerm: (term: string) => boolean
): boolean => {
  const holds = (part: string): boolean => isHolding(part, isTerm);
  const alternatives = splitOutside(expression, '||');

  if (alternatives.length > 1) return alternatives.some(holds);

  const terms = splitOutside(expression, '&&');

  if (terms.length > 1) return terms.every(holds);

  return expression.startsWith('(') && expression.endsWith(')') ?
      holds(expression.slice(1, -1).trim())
    : isTerm(expression);
};

const runsOnPullRequest = (
  condition: unknown,
  isTerm = isHoldingTerm
): boolean =>
  condition === undefined ||
  condition === true ||
  (typeof condition === 'string' &&
    isHolding(
      condition
        .trim()
        .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
        .trim(),
      isTerm
    ));

const isBlocking = (entry: Record<string, unknown>): boolean =>
  runsOnPullRequest(entry.if) &&
  (entry['continue-on-error'] === undefined ||
    entry['continue-on-error'] === false);

const RUNS_AFTER_A_FAILURE = /always\(\)|!\s*cancelled\(\)/;

const defaultFolder = ({defaults}: Record<string, unknown>): unknown =>
  isRecord(defaults) && isRecord(defaults.run) ?
    defaults.run['working-directory']
  : undefined;

const isAtRoot = (folder: unknown): boolean =>
  folder === undefined || folder === '.' || folder === './';

// An `exit` whose status is not a written non-zero number can end the script
// green.
const MAY_EXIT_GREEN = /\bexit\b(?!\s+[1-9])/;

// A line that can make a later line of its block conditional.
const OPENS_CONDITION =
  /^(?:case|elif|else|for|if|select|until|while)\b|(?:\bdo|\bthen|&&|\|\||[(\\{|])$/;

const exitsUnconditionally = (block: readonly string[]): boolean => {
  const exit = block.findIndex((line) => /^exit [1-9]/.test(line));

  return (
    exit !== -1 &&
    !block.slice(0, exit).some((line) => OPENS_CONDITION.test(line))
  );
};

// Whether `step` is known to fail on any result of the job `needed` but
// `success`. A step that only prints or posts the result leaves its job green.
const failsUnlessSucceeded = (
  {env, if: condition, run}: Record<string, unknown>,
  needed: string
): boolean => {
  // A matrix or step-output gate, open for a suite step, can skip this one.
  if (typeof run !== 'string' || !runsOnPullRequest(condition, isCertainTerm)) {
    return false;
  }

  const escaped = needed.replaceAll(/[^\w-]/g, String.raw`\$&`);
  const expression = String.raw`\$\{\{\s*needs\.${escaped}\.result\s*\}\}`;
  const holdsResult = new RegExp(`^${expression}$`);
  const variables = Object.entries(isRecord(env) ? env : {}).flatMap(
    ([name, value]) =>
      (
        /^\w+$/.test(name) &&
        typeof value === 'string' &&
        holdsResult.test(value.trim())
      ) ?
        [String.raw`\$\{?${name}\}?`]
      : []
  );
  const operand = `"(?:${[expression, ...variables].join('|')})"`;
  const success = '"?success"?';
  const script = run.trim();

  if (
    new RegExp(`^test ${operand} = ${success}$`).test(script) ||
    new RegExp(String.raw`^\[ ${operand} = ${success} \]$`).test(script)
  ) {
    return true;
  }

  // Else a top-level `if` on any other result that exits non-zero.
  const lines = script.split('\n');
  const guard = new RegExp(
    String.raw`^if \[ ${operand} != ${success} \]; then$`
  );
  const start = lines.findIndex((line) => guard.test(line));
  const rest = lines.slice(start + 1).map((line) => line.trim());
  const end = rest.indexOf('fi');

  return (
    start !== -1 &&
    end !== -1 &&
    !lines.some((line) => MAY_EXIT_GREEN.test(line)) &&
    exitsUnconditionally(rest.slice(0, end))
  );
};

const readJob = (
  [id, job]: [string, unknown],
  workflowFolder: unknown
): Job[] => {
  if (!isRecord(job)) return [];

  const steps = (
    Array.isArray(job.steps) ?
      job.steps.filter(isRecord)
    : []).filter(isBlocking);
  const folder = defaultFolder(job) ?? workflowFolder;
  const isFollowing =
    typeof job.if === 'string' && RUNS_AFTER_A_FAILURE.test(job.if);
  const isSkippable = !isFollowing && asList(job.needs).length > 0;

  return [
    {
      follows:
        isFollowing ?
          asList(job.needs).filter((needed) =>
            steps.some((step) => failsUnlessSucceeded(step, needed))
          )
        : [],
      id,
      isBlocking: isBlocking(job),
      name: typeof job.name === 'string' ? job.name : id,
      runs: steps
        .filter((step) => isAtRoot(step['working-directory'] ?? folder))
        .map(({run}) => (typeof run === 'string' ? run.trim() : ''))
        .filter(
          (run) => run !== '' && !(isSkippable && run.startsWith('pnpm '))
        ),
    },
  ];
};

const readWorkflow = (text: string): unknown => {
  try {
    return parseYaml(text);
  } catch {
    return undefined;
  }
};

/**
 * The commands a required check stands for: the `runs` of each blocking job in
 * `text`, a workflow, that `required` names, and of the needed jobs those follow.
 * With `into`, the pull request's base branch, a branch filter has to name it;
 * without, branch filters are not read.
 */
export const requiredCommands = (
  text: string,
  required: readonly string[],
  into?: PullRequestTarget
): string[] => {
  const workflow = readWorkflow(text);

  if (
    !isRecord(workflow) ||
    !isRecord(workflow.jobs) ||
    !isStartedByPullRequest(workflow.on, into)
  ) {
    return [];
  }

  const workflowFolder = defaultFolder(workflow);
  const jobs = Object.entries(workflow.jobs).flatMap((entry) =>
    readJob(entry, workflowFolder)
  );
  const reached = new Set(jobs.filter(({name}) => required.includes(name)));

  // A set visits what is added to it while it is walked.
  for (const job of reached) {
    for (const needed of jobs) {
      if (job.isBlocking && job.follows.includes(needed.id))
        reached.add(needed);
    }
  }

  return [...reached].flatMap((job) => (job.isBlocking ? job.runs : []));
};

// True too when git cannot say.
const editsGithubFolder = (context: FlowContext): boolean => {
  const branch = changedPaths(context, `${context.base}...HEAD`);

  return (
    branch === undefined || branch.some((file) => file.startsWith('.github/'))
  );
};

const readCommands = (context: FlowContext): string[] => {
  // GitHub runs the workflows as the pull request leaves them, and a branch that
  // edits one is the case where the text here is least sure to say what runs.
  if (editsGithubFolder(context)) return [];

  const listed = git(
    context,
    ...gitZArgs('ls-tree', ['--name-only', 'HEAD', '--', WORKFLOW_FOLDER])
  );
  const files = splitZStream(listed.stdout).filter((file) =>
    /\.ya?ml$/.test(file)
  );

  if (listed.exitCode !== 0 || files.length === 0) return [];

  const required = readRequiredNames(context) ?? [];

  if (required.length === 0) return [];

  const into = {baseBranch: readBaseBranch(context)};

  return files.flatMap((file) =>
    requiredCommands(showAt(context, 'HEAD', file) ?? '', required, into)
  );
};

// Kept for one head only: a fix of the audit's can edit a workflow, and from its
// commit on nothing is left to CI.
const commandsAtHead = new WeakMap<
  FlowContext['state'],
  {commands: readonly string[]; head: string}
>();

const ciCommands = (context: FlowContext): readonly string[] => {
  const {exitCode, stdout: head} = git(context, 'rev-parse', 'HEAD');

  if (exitCode !== 0) return [];

  const known = commandsAtHead.get(context.state);

  if (known?.head === head) return known.commands;

  const commands = readCommands(context);

  commandsAtHead.set(context.state, {commands, head});

  return commands;
};

// Whether CI's own filters run its app checks for a change whose code is `code`,
// and for every file of it, so that a later commit cannot leave one out. CI reads
// `changed`, comment-only files included, to tell a dependency update.
const isRunFor = (
  code: readonly string[] | undefined,
  changed = code
): boolean =>
  code !== undefined &&
  changed !== undefined &&
  code.every((file) => MEMBER_FOLDER.test(file)) &&
  changed.some((file) => MEMBER_FOLDER.test(file) && !MANIFEST.test(file));

const scriptsOf = (
  {effects, root}: FlowContext,
  folder: string
): Record<string, unknown> => {
  const manifest = parseJson(
    effects.readFile(path.join(root, folder, 'package.json')) ?? ''
  );

  return isRecord(manifest) && isRecord(manifest.scripts) ?
      manifest.scripts
    : {};
};

// Whether the related tests stand in for the suite in every package the change
// or the registry names: one with a suite and no such script would go untested.
const hasRelatedTests = (
  context: FlowContext,
  paths: readonly string[]
): boolean => {
  const registry = parseJson(
    context.effects.readFile(path.join(context.root, '.gaia/packages.json')) ??
      ''
  );
  const registered = (Array.isArray(registry) ? registry : []).map(
    (entry: unknown) => (isRecord(entry) ? entry.path : undefined)
  );
  const folders = new Set([
    ...asList(registered),
    ...paths.flatMap((file) => MEMBER_FOLDER.exec(file)?.[0] ?? []),
  ]);
  const tested = [...folders]
    .map((folder) => scriptsOf(context, folder))
    .filter((scripts) => scripts['test:ci'] !== undefined);

  return tested.length > 0 && tested.every(isSubsetOfSuite);
};

// The runs in which a fix left the suite to CI.
const suiteLeft = new WeakSet<FlowContext['state']>();

/**
 * Whether the uncommitted fix leaves the full test suite to CI, so its gate runs
 * the related tests only. The answer is the same from the gate to the commit.
 */
export const isSuiteLeftToCi = (context: FlowContext): boolean => {
  const changed = tierPaths(context, 'fix');

  if (changed === undefined) return false;

  const paths = selectCodeChanges(context, changed, {since: 'HEAD'});
  const isLeft =
    isRunFor(paths) &&
    hasRelatedTests(context, paths) &&
    ciCommands(context).includes('pnpm test:ci');

  if (isLeft) suiteLeft.add(context.state);

  return isLeft;
};

/**
 * Whether the suite was left to CI and the branch has since edited `.github/`,
 * with no passing run of it beside a review on this head.
 */
export const isSuiteOwedHere = (context: FlowContext): boolean => {
  if (!suiteLeft.has(context.state) || !editsGithubFolder(context))
    return false;

  const last = context.suite?.last;

  return !(
    last?.isPassing === true &&
    last.head === git(context, 'rev-parse', 'HEAD').stdout.trim()
  );
};

const PLAYWRIGHT_SCRIPT = /^pnpm -C (?<folder>\S+) pw$/;

// The runs whose final tier left Playwright to CI.
const playwrightLeft = new WeakSet<FlowContext['state']>();

// The whole pull request's code: CI compares with its last green commit, and a
// root data file the gate pattern leaves out can still change what runs.
const isBranchRunByCi = (context: FlowContext): boolean => {
  const paths = changedPaths(context, `${context.base}...HEAD`);

  return isRunFor(
    paths &&
      selectCodeChanges(context, paths, {since: context.base, until: 'HEAD'}),
    paths
  );
};

/**
 * Whether Playwright was left to CI and the branch has since edited `.github/`
 * or code outside the app folders, where CI may no longer run it.
 */
export const isPlaywrightOwed = (context: FlowContext): boolean =>
  playwrightLeft.has(context.state) &&
  (editsGithubFolder(context) || !isBranchRunByCi(context));

/** Whether the final tier leaves Playwright to CI. */
export const isPlaywrightLeftToCi = (context: FlowContext): boolean => {
  if (!isBranchRunByCi(context)) return false;

  const script = scriptsOf(context, '.').pw;
  const folder =
    typeof script === 'string' ?
      PLAYWRIGHT_SCRIPT.exec(script)?.groups?.folder
    : undefined;
  const commands = ciCommands(context);
  const isLeft =
    commands.includes('pnpm pw') ||
    (folder !== undefined &&
      [
        `pnpm -C ${folder} pw`,
        `pnpm -C ${folder} exec playwright test`,
        `pnpm -C ${folder} exec playwright test --pass-with-no-tests`,
      ].some((command) => commands.includes(command)));

  if (isLeft) {
    playwrightLeft.add(context.state);
    logEvent(context, {check: 'e2e', kind: 'left-to-ci'});
  }

  return isLeft;
};
