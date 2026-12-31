/**
 * Which checks the audit leaves to CI. It leaves one only when it can tell that
 * a required check of the pull request runs the same command on the commit the
 * audit pushes, since the run then waits for that check and takes a failure as a
 * finding. Whatever it cannot tell keeps the local run.
 */
import {load as parseYaml} from 'js-yaml';
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {readRequiredNames} from './ci-required.js';
import {selectCodeChanges} from './comment-only.js';
import {isSubsetOfSuite} from './commit-checks.js';
import {affectingPaths, changedPaths as tierPaths} from './gate-changes.js';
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

const asList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter(
    (entry): entry is string => typeof entry === 'string'
  );

// The terms known to hold on a pull request. A matrix or step-output test is one
// leg's or one change's gate, taken as open. A skipped step leaves its job green,
// so any other term is unknown.
const HOLDING_TERM =
  /^(?:true|always\(\)|!\s*cancelled\(\)|github\.event_name\s*==\s*'pull_request'|(?:matrix|steps\.[\w-]+\.outputs)\.[\w-]+\s*==\s*'[^']*')$/;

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

const isHolding = (expression: string): boolean => {
  const alternatives = splitOutside(expression, '||');

  if (alternatives.length > 1) return alternatives.some(isHolding);

  const terms = splitOutside(expression, '&&');

  if (terms.length > 1) return terms.every(isHolding);

  return expression.startsWith('(') && expression.endsWith(')') ?
      isHolding(expression.slice(1, -1).trim())
    : HOLDING_TERM.test(expression);
};

const runsOnPullRequest = (condition: unknown): boolean =>
  condition === undefined ||
  condition === true ||
  (typeof condition === 'string' &&
    isHolding(
      condition
        .trim()
        .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
        .trim()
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
  const read = JSON.stringify(steps);

  return [
    {
      follows:
        isFollowing ?
          asList(job.needs).filter((needed) =>
            read.includes(`needs.${needed}.result`)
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

// A workflow with a path filter may not start, so it proves nothing.
const isStartedByPullRequest = (triggers: unknown): boolean => {
  if (!isRecord(triggers)) return asList(triggers).includes('pull_request');

  if (!Object.hasOwn(triggers, 'pull_request')) return false;

  const options = triggers.pull_request;

  return (
    !isRecord(options) || !('paths' in options || 'paths-ignore' in options)
  );
};

const readWorkflow = (text: string): unknown => {
  try {
    return parseYaml(text);
  } catch {
    return undefined;
  }
};

/**
 * The commands a required check stands for: each whole `run` text of the jobs in
 * `text`, a workflow, that `required` names and of the needed jobs those follow.
 */
export const requiredCommands = (
  text: string,
  required: readonly string[]
): string[] => {
  const workflow = readWorkflow(text);

  if (
    !isRecord(workflow) ||
    !isRecord(workflow.jobs) ||
    !isStartedByPullRequest(workflow.on)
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

const readCommands = (context: FlowContext): string[] => {
  const {base} = context;
  const branch = changedPaths(context, `${base}...HEAD`);

  // GitHub runs the workflows as the pull request leaves them, and a branch that
  // edits one is the case where the text here is least sure to say what runs.
  if (
    branch === undefined ||
    branch.some((file) => file.startsWith('.github/'))
  ) {
    return [];
  }

  const listed = git(
    context,
    ...gitZArgs('ls-tree', ['--name-only', 'HEAD', '--', WORKFLOW_FOLDER])
  );
  const files = splitZStream(listed.stdout).filter((file) =>
    /\.ya?ml$/.test(file)
  );

  if (listed.exitCode !== 0 || files.length === 0) return [];

  const required = readRequiredNames(context) ?? [];

  return required.length === 0 ?
      []
    : files.flatMap((file) =>
        requiredCommands(showAt(context, 'HEAD', file) ?? '', required)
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

// Whether CI's own filters run its app checks for a change of `paths`, and for
// every one of them, so that a later commit cannot leave one out.
const isRunFor = (paths: readonly string[] | undefined): boolean =>
  paths !== undefined &&
  paths.every((file) => MEMBER_FOLDER.test(file)) &&
  paths.some((file) => !MANIFEST.test(file));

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

/**
 * Whether the uncommitted fix leaves the full test suite to CI, so its gate runs
 * the related tests only. The answer is the same from the gate to the commit.
 */
export const isSuiteLeftToCi = (context: FlowContext): boolean => {
  const changed = tierPaths(context, 'fix');

  if (changed === undefined) return false;

  const paths = selectCodeChanges(context, changed, {since: 'HEAD'});

  return (
    isRunFor(paths) &&
    hasRelatedTests(context, paths) &&
    ciCommands(context).includes('pnpm test:ci')
  );
};

const PLAYWRIGHT_SCRIPT = /^pnpm -C (?<folder>\S+) pw$/;

/** Whether the final tier leaves Playwright to CI. */
export const isPlaywrightLeftToCi = (context: FlowContext): boolean => {
  const paths = tierPaths(context, 'final');

  if (!isRunFor(paths && affectingPaths(context, 'final', paths))) return false;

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

  if (isLeft) logEvent(context, {check: 'e2e', kind: 'left-to-ci'});

  return isLeft;
};
