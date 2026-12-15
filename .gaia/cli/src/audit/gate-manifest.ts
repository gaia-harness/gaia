/**
 * The maintainer fix tier's release manifest check, and the index copy it
 * reads so a file the fixer created counts as shipped.
 */
import path from 'node:path';
import type {GateStep} from './gate.js';
import type {FlowContext} from './state.js';
import {logEvent} from './state.js';

// `git ls-files` lists no file the fixer created, since nothing stages one
// before the commit: run on the real index, the check would pass a new
// shipped file with no manifest answer and CI would fail it instead.
// `runFixGate` points it at a copy of the index holding what the commit would
// stage (`stageWorkingIndex`).
export const releaseManifestStep: GateStep = {
  args: ['.gaia/cli/gaia-maintainer', 'release', 'manifest', '--check'],
  command: 'node',
  name: 'release-manifest',
  timeoutSeconds: 300,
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
 * staged with `stagePaths`. Without a staged copy the step reads the real
 * index: it still catches a stale answer for a tracked file, and CI still
 * checks a new one.
 */
export const withWorkingIndex = (
  context: FlowContext,
  steps: readonly GateStep[],
  stagePaths: readonly string[] | undefined
): readonly GateStep[] => {
  if (!steps.includes(releaseManifestStep)) return steps;

  const indexFile = path.join(context.auditFolder, 'index-gate');
  const {isStaged} = stageWorkingIndex(context, indexFile, stagePaths);

  if (!isStaged) {
    logEvent(context, {kind: 'gate-index-unstaged'});

    return steps;
  }

  return steps.map((step) =>
    step === releaseManifestStep ?
      {...step, env: {GIT_INDEX_FILE: indexFile}}
    : step
  );
};
