/**
 * The maintainer fix tier's release manifest check, and the index copy it
 * reads so a file the fixer created counts as shipped.
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {GateStep} from './gate.js';
import type {FlowContext} from './state.js';

// `git ls-files` lists no file the fixer created, since nothing stages one
// before the commit: run on the real index, the check would pass a new
// shipped file with no manifest answer and CI would fail it instead.
// `withWorkingIndex` points it at a copy of the index holding what the commit
// would stage.
export const releaseManifestStep: GateStep = {
  args: ['.gaia/cli/gaia-maintainer', 'release', 'manifest', '--check'],
  command: 'node',
  name: 'release-manifest',
  timeoutSeconds: 300,
};

const outputLines = (result: ProcessResult): Set<string> =>
  new Set(
    `${result.stdout}\n${result.stderr}`
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
  );

/**
 * Whether a gate step's result fails the fix. A failing manifest check on the
 * staged copy fails it unless the real index's run also fails and prints
 * every output line the staged run prints: a gap the author or main already
 * left reports on both and is no fix's doing, which the fixer could not repair
 * in budget anyway.
 * `rerun` runs the same step on the real index.
 */
export const isFixFailure = async (
  step: GateStep,
  result: ProcessResult,
  rerun: () => Promise<ProcessResult>
): Promise<boolean> => {
  if (result.exitCode === 0) return false;

  if (step.name !== releaseManifestStep.name) return true;

  const before = await rerun();

  if (before.exitCode === 0) return true;

  const known = outputLines(before);

  return [...outputLines(result)].some((line) => !known.has(line));
};

/**
 * Copies the real index to `indexFile` and stages the working tree in the
 * copy, only `paths` when given, as a commit of it would stage it; no ref and
 * no real index changes. Returns git's error output on failure.
 */
export const stageWorkingIndex = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  indexFile: string,
  paths?: readonly string[]
): {isStaged: boolean; stderr: string} => {
  const realIndex = context.effects.run('git', [
    '-C',
    context.root,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'index',
  ]);

  if (realIndex.exitCode !== 0) {
    return {isStaged: false, stderr: realIndex.stderr};
  }

  const copied = context.effects.run('cp', [
    realIndex.stdout.trim(),
    indexFile,
  ]);

  if (copied.exitCode !== 0) return {isStaged: false, stderr: copied.stderr};

  if (paths?.length === 0) return {isStaged: true, stderr: ''};

  const added = context.effects.run(
    'git',
    ['-C', context.root, 'add', '-A', ...(paths ? ['--', ...paths] : [])],
    {env: {...process.env, GIT_INDEX_FILE: indexFile}}
  );

  return {isStaged: added.exitCode === 0, stderr: added.stderr};
};

/**
 * Points the release manifest step, when the tier runs it, at an index copy
 * staged with `stagePaths`. Abandons the fix when no copy can be staged: on
 * the real index the step would pass a new shipped file with no answer.
 */
export const withWorkingIndex = (
  context: FlowContext,
  steps: readonly GateStep[],
  stagePaths: readonly string[] | undefined
): readonly GateStep[] => {
  if (!steps.includes(releaseManifestStep)) return steps;

  const indexFile = path.join(context.auditFolder, 'index-gate');
  const {isStaged, stderr} = stageWorkingIndex(context, indexFile, stagePaths);

  if (!isStaged) {
    throw new FixAbandoned(
      `gate: the index copy was not staged: ${stderr.trim().slice(-300)}`,
      'the release manifest check could not read what the fix would commit'
    );
  }

  return steps.map((step) =>
    step === releaseManifestStep ?
      {...step, env: {GIT_INDEX_FILE: indexFile}}
    : step
  );
};
