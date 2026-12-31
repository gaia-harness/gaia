/**
 * The proof that lets the commit hook skip a check the audit just passed. The
 * gate notes the tree its typecheck and tests passed on. Before a fix is
 * committed, the driver writes a record named for the tree about to be
 * committed, in the protected audit folder, which Claude's own tools cannot
 * write. `.gaia/scripts/audited-commit-check.sh` reads it in the hook.
 */
import {load as parseYaml} from 'js-yaml';
import picomatch from 'picomatch';
import path from 'node:path';
import {selectCodeChanges} from './comment-only.js';
import {listTreeChanges, writeWorkingTree} from './fix-session.js';
import type {GateResult} from './gate-steps.js';
import {recordDirectory} from './record.js';
import type {FlowContext} from './state.js';
import {git, isRecord, showAt} from './step-helpers.js';

/** The gate step that runs the hook's own test script in every workspace member. */
export const RELATED_TESTS_STEP = 'related-tests';

// By the gate step's name: the root script that step runs, and the package
// script the hook runs. The related tests need no root script: their step runs
// the hook's script itself.
const COVERED_CHECKS = [
  {hookScript: 'typecheck', rootScript: 'typecheck', step: 'typecheck'},
  {hookScript: 'test:lint-staged', rootScript: 'test:ci', step: 'unit'},
  {
    hookScript: 'test:lint-staged',
    rootScript: undefined,
    step: RELATED_TESTS_STEP,
  },
] as const;

type CoveredCheck = (typeof COVERED_CHECKS)[number];

const checkedTrees = new WeakMap<
  FlowContext['state'],
  Map<CoveredCheck['step'], string>
>();
const treesUnderCheck = new WeakMap<FlowContext['state'], string>();

const workingTree = (context: FlowContext): string | undefined => {
  const written = writeWorkingTree(
    context,
    path.join(context.auditFolder, 'index-checked')
  );

  return 'error' in written ? undefined : written.tree;
};

/** Notes the tree the gate's typecheck and tests are about to read. Call it after every step that writes files. */
export const startCheckedTree = (context: FlowContext): void => {
  const tree = workingTree(context);

  if (tree === undefined) treesUnderCheck.delete(context.state);
  else treesUnderCheck.set(context.state, tree);
};

/** Records which checks passed on the noted tree, unless the files changed while they ran. */
export const settleCheckedTree = (
  context: FlowContext,
  {isPassing, passed = []}: Pick<GateResult, 'isPassing' | 'passed'>
): void => {
  const tree = treesUnderCheck.get(context.state);

  treesUnderCheck.delete(context.state);

  if (!isPassing || tree === undefined || workingTree(context) !== tree) return;

  const trees =
    checkedTrees.get(context.state) ?? new Map<CoveredCheck['step'], string>();

  for (const {step} of COVERED_CHECKS) {
    if (passed.includes(step)) trees.set(step, tree);
  }

  checkedTrees.set(context.state, trees);
};

/** Whether the gate's full test suite passed on the tree the real index holds. */
export const didSuitePassOnIndex = (context: FlowContext): boolean => {
  const checked = checkedTrees.get(context.state)?.get('unit');

  return (
    checked !== undefined &&
    git(context, 'write-tree').stdout.trim() === checked
  );
};

const parsed = (
  text: string | undefined,
  parse: (source: string) => unknown
): unknown => {
  try {
    return text === undefined ? undefined : parse(text);
  } catch {
    return undefined;
  }
};

const scriptsAt = (
  context: FlowContext,
  tree: string,
  file: string
): Record<string, unknown> => {
  const manifest = parsed(showAt(context, tree, file), JSON.parse);

  return isRecord(manifest) && isRecord(manifest.scripts) ?
      manifest.scripts
    : {};
};

const isWorkspaceMember = (
  patterns: readonly string[],
  folder: string
): boolean =>
  patterns.some(
    (pattern) => !pattern.startsWith('!') && picomatch.isMatch(folder, pattern)
  ) &&
  !patterns.some(
    (pattern) =>
      pattern.startsWith('!') && picomatch.isMatch(folder, pattern.slice(1))
  );

const RECURSIVE_RUN =
  /^pnpm -r(?: --if-present| --no-bail| --workspace-concurrency=\d+)* run (?<name>\S+)$/;

// Only this spelling is known to run the script in every workspace member. A
// filter, for one, would leave members out.
const runsInEveryMember = (script: unknown, name: string): boolean =>
  typeof script === 'string' &&
  RECURSIVE_RUN.exec(script)?.groups?.name === name;

const VITEST_RUN =
  /^vitest(?=.* --run(?: |$))(?: --run| --passWithNoTests| --coverage| --changed| --bail \d+)+$/;

/**
 * Whether the hook's tests are a subset of the suite: only when the two commands
 * differ in nothing but which tests they select and when they stop.
 */
export const isSubsetOfSuite = (scripts: Record<string, unknown>): boolean => {
  const suite = scripts['test:ci'];
  const changed = scripts['test:lint-staged'];

  return (
    typeof suite === 'string' &&
    typeof changed === 'string' &&
    VITEST_RUN.test(suite) &&
    !suite.includes(' --changed') &&
    VITEST_RUN.test(changed)
  );
};

/** The packages, by path, whose hook check the gate step covers in `tree`. */
const coveredPackages = (
  context: FlowContext,
  tree: string,
  {hookScript, rootScript}: CoveredCheck
): string[] => {
  const packages = parsed(
    showAt(context, tree, '.gaia/packages.json'),
    JSON.parse
  );
  const workspace = parsed(
    showAt(context, tree, 'pnpm-workspace.yaml'),
    parseYaml
  );
  const patterns =
    isRecord(workspace) && Array.isArray(workspace.packages) ?
      workspace.packages.map(String)
    : [];
  const rootScripts = scriptsAt(context, tree, 'package.json');

  if (
    !Array.isArray(packages) ||
    (rootScript !== undefined &&
      !runsInEveryMember(rootScripts[rootScript], rootScript))
  ) {
    return [];
  }

  return packages
    .map((entry: unknown) => (isRecord(entry) ? entry.path : undefined))
    .filter((folder) => typeof folder === 'string')
    .filter(
      (folder) =>
        folder !== '.' &&
        isWorkspaceMember(patterns, folder) &&
        (hookScript === 'typecheck' ||
          rootScript === undefined ||
          isSubsetOfSuite(scriptsAt(context, tree, `${folder}/package.json`)))
    );
};

// A comment-only or docs-only change since the checked tree gives the check
// nothing new to answer.
const isStillChecked = (
  context: FlowContext,
  checked: string,
  tree: string
): boolean => {
  const changes = listTreeChanges(context, checked, tree);

  return (
    'paths' in changes &&
    selectCodeChanges(context, changes.paths, {since: checked, until: tree})
      .length === 0
  );
};

const keepNothing = (): void => {};

/**
 * Writes the record for the commit the real index holds, when a check has
 * proof for its tree. Returns the record's remover, for when the commit ends.
 */
export const recordCommitChecks = (context: FlowContext): (() => void) => {
  const trees = checkedTrees.get(context.state);

  if (trees === undefined) return keepNothing;

  const tree = git(context, 'write-tree').stdout.trim();

  if (tree === '') return keepNothing;

  const recorded = COVERED_CHECKS.flatMap((check) => {
    const checked = trees.get(check.step);

    return checked !== undefined && isStillChecked(context, checked, tree) ?
        coveredPackages(context, tree, check).map(
          (folder) => `${check.hookScript}\t${folder}\n`
        )
      : [];
  });

  if (recorded.length === 0) return keepNothing;

  const directory = recordDirectory(context.mainRoot);
  const file = path.join(directory, `commit-checks-${tree}`);

  context.effects.mkdir(directory);
  context.effects.writeFile(file, recorded.join(''));

  return () => {
    context.effects.run('rm', ['-f', file]);
  };
};
