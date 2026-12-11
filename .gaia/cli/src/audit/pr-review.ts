/**
 * The PR review: one read-only reviewer over a bundle of the whole pull
 * request, with the brief standing in as its spec. Its findings take the same
 * path as the code review's. A finding about the PR body stays in the list;
 * the fix step records it.
 */
import path from 'node:path';
import {AuditStop, readPrompt} from './model.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {callStep, makeTempDirectory, parseArray} from './step-helpers.js';

const ATTEMPTS = 2;

const script = (context: FlowContext, name: string): string =>
  path.join(context.machineryRoot, '.gaia/scripts', name);

const buildBundle = (context: FlowContext, directory: string): string => {
  const bundle = path.join(directory, 'bundle');
  const built = context.effects.run('bash', [
    script(context, 'pr-review-bundle.sh'),
    '--root',
    context.root,
    '--pr',
    String(context.pr),
    '--out',
    bundle,
  ]);

  if (built.exitCode !== 0) {
    logEvent(context, {
      exitCode: built.exitCode,
      kind: 'pr-review-bundle-failed',
      output: `${built.stdout}${built.stderr}`.trim().slice(-500),
    });

    throw new AuditStop(
      'parked',
      `the PR review bundle failed (exit ${built.exitCode})`
    );
  }

  // The bundle's spec is the issues' text; the audit judges against the brief.
  const brief = context.effects.readFile(context.briefFile) ?? '';

  context.effects.writeFile(path.join(bundle, 'spec.md'), brief);

  return bundle;
};

const guard = (
  context: FlowContext,
  args: readonly string[]
): {detail: string; exitCode: number} => {
  const result = context.effects.run('bash', [
    script(context, 'pr-review-guard.sh'),
    ...args,
  ]);

  // The guard prints a difference on stdout, but a command that failed under
  // it (jq, gh) writes only to stderr; a reason missing both says nothing.
  return {
    detail: [result.stdout.trim(), result.stderr.trim()]
      .filter((part) => part !== '')
      .join('; '),
    exitCode: result.exitCode,
  };
};

/**
 * The files the driver itself writes during the review's model call: the
 * call's own files and the event row `callModel` appends. Nothing wider.
 */
const ownCallFiles = (context: FlowContext, step: string): string[] => [
  ...['prompt.txt', 'out.json', 'stderr.txt'].map((suffix) =>
    path.join(context.auditFolder, 'calls', `${step}.${suffix}`)
  ),
  path.join(context.auditFolder, 'events.jsonl'),
];

/** One reviewer call between a snapshot and a compare; the findings, if any. */
const attemptReview = async (
  context: FlowContext,
  paths: {bundle: string; directory: string},
  attempt: number
): Promise<undefined | unknown[]> => {
  const before = path.join(paths.directory, `guard-before-${attempt}.json`);
  const after = path.join(paths.directory, `guard-after-${attempt}.json`);
  const output = path.join(paths.directory, 'pr-review.json');
  const step = `pr-review-${attempt}`;
  const snapshot = guard(context, [
    'snapshot',
    '--root',
    context.root,
    '--run-folder',
    context.runFolder,
    '--pr',
    String(context.pr),
    '--out',
    before,
    ...ownCallFiles(context, step).flatMap((file) => ['--exempt', file]),
  ]);

  if (snapshot.exitCode !== 0) {
    logEvent(context, {
      detail: snapshot.detail.slice(0, 500),
      kind: 'pr-review-snapshot-failed',
    });

    throw new AuditStop(
      'parked',
      'the tree could not be snapshotted for the PR review'
    );
  }

  await callStep(context, {
    agent: 'pr-reviewer',
    kind: 'pr-review',
    label: 'PR review',
    prompt: readPrompt(context, 'pr-review', {
      BUNDLE: paths.bundle,
      OUTPUT: output,
    }),
    shape: 'agentWrite',
    step,
  });

  const compared = guard(context, [
    'compare',
    '--before',
    before,
    '--after',
    after,
    '--output-file',
    output,
  ]);

  if (compared.exitCode !== 0) {
    logEvent(context, {
      detail: compared.detail.slice(0, 500),
      kind: 'pr-review-tree-changed',
    });

    throw new AuditStop('parked', 'the PR reviewer changed the tree');
  }

  return parseArray(context.effects.readFile(output) ?? '');
};

/** Runs the PR review; parks on a failed bundle, a moved tree, or no array twice. */
export const runPrReview = async (context: FlowContext): Promise<Finding[]> => {
  const directory = makeTempDirectory(context, 'the PR review');
  const bundle = await timeStage(context, 'PR review bundle', () =>
    buildBundle(context, directory)
  );

  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    // Attempts are sequential on purpose: the second runs only after the first
    // wrote nothing.
    // eslint-disable-next-line no-await-in-loop -- a retry follows the failure
    const raw = await attemptReview(context, {bundle, directory}, attempt);

    if (raw !== undefined) {
      const findings = addFindings(context, 'pr-review', raw);

      logEvent(context, {findings: findings.length, kind: 'pr-review'});

      return findings;
    }
  }

  throw new AuditStop(
    'parked',
    'the PR reviewer wrote no findings array twice'
  );
};
