/**
 * The maintainer fix tier's release manifest check, and the index copy it
 * reads so a file the fixer created counts as shipped.
 */
import {z} from 'zod';
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {GateStep} from './gate.js';
import type {FlowContext} from './state.js';
import {parseJson} from './step-helpers.js';

// `git ls-files` lists no file the fixer created, since nothing stages one
// before the commit: run on the real index, the check would pass a new
// shipped file with no manifest answer and CI would fail it instead.
// `withWorkingIndex` points it at a copy of the index holding what the commit
// would stage.
export const releaseManifestStep: GateStep = {
  args: [
    '.gaia/cli/gaia-maintainer',
    'release',
    'manifest',
    '--check',
    '--json',
  ],
  command: 'node',
  name: 'release-manifest',
  timeoutSeconds: 300,
};

// The check's `--json` report holds one array per kind of drift, and the
// version drift when there is one.
const driftReportSchema = z.looseObject({
  drift: z.array(z.unknown()),
  extra: z.array(z.unknown()),
  missing: z.array(z.unknown()),
  regionDrift: z.array(
    z.object({
      contractDrift: z.string().optional(),
      extra: z.array(z.string()),
      missing: z.array(z.string()),
      regionId: z.string(),
    })
  ),
});

// One item per reported drift, whatever its kind, and one per path of a
// region, so two runs compare by what each found rather than by report lines,
// whose counts change with any file either run adds. Undefined when the output
// holds no report: the check crashed or timed out.
const driftItems = (result: ProcessResult): Set<string> | undefined => {
  const report = driftReportSchema.safeParse(parseJson(result.stdout));

  if (!report.success) return undefined;

  const {regionDrift, ...rest} = report.data;

  return new Set([
    ...Object.entries(rest).flatMap(([kind, value]) =>
      (Array.isArray(value) ? value
      : value === undefined ? []
      : [value]
      ).map((entry) => `${kind} ${JSON.stringify(entry)}`)
    ),
    ...regionDrift.flatMap(({contractDrift, extra, missing, regionId}) => [
      ...missing.map((file) => `region ${regionId} missing ${file}`),
      ...extra.map((file) => `region ${regionId} extra ${file}`),
      ...(contractDrift === undefined ?
        []
      : [`region ${regionId} contract ${contractDrift}`]),
    ]),
  ]);
};

/**
 * Whether a gate step's result fails the fix. A failing manifest check on the
 * staged copy fails it unless both it and the real index's run report drift
 * and the real index's report holds every drift the staged one does: a gap the
 * author or main already left reports on both and is no fix's doing, which
 * the fixer could not repair in budget anyway. A check that reports nothing
 * it found, as when it crashes or times out, fails the fix.
 * `rerun` runs the same step on the real index and logs its output; `log`
 * appends to the gate log, whose end the repair reads, so it closes on the
 * drift the fix made, or on all the staged drift when the real index gives no
 * report to compare.
 */
export const isFixFailure = async (
  step: GateStep,
  result: ProcessResult,
  {
    log,
    rerun,
  }: {log: (text: string) => void; rerun: () => Promise<ProcessResult>}
): Promise<boolean> => {
  if (result.exitCode === 0) return false;

  if (step.name !== releaseManifestStep.name) return true;

  const staged = driftItems(result);

  if (staged === undefined || staged.size === 0) return true;

  const before = await rerun();
  const known = driftItems(before);
  const header = `===== ${step.name} (real index) exit ${before.exitCode}\n`;

  if (known === undefined) {
    log(
      `${header}no drift report from the real index, so the staged copy's drift, to repair:\n${[...staged].join('\n')}\n`
    );

    return true;
  }

  const made = [...staged].filter((item) => !known.has(item));

  log(
    `${header}${
      made.length === 0 ?
        'no drift the fix made\n'
      : `drift the fix made, to repair:\n${made.join('\n')}\n`
    }`
  );

  return made.length > 0;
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
