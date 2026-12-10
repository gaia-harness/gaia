/**
 * The PR review: one read-only reviewer over a bundle of the pull request,
 * with the brief standing in as its spec. Its findings take the same
 * path as the code review's. A finding about the PR body stays in the list;
 * the fix step records it.
 */
import path from 'node:path';
import {AuditStop, readPrompt} from './model.js';
import {markSecurityByFile, writeReviewScope} from './review-scope.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {callStep, git, makeTempDirectory, parseArray} from './step-helpers.js';
import {branchChangesSince, carriedUnpublishedFiles} from './tier.js';

const ATTEMPTS = 2;

const script = (context: FlowContext, name: string): string =>
  path.join(context.machineryRoot, '.gaia/scripts', name);

/**
 * A run whose ancestor chain already ran a PR review narrows the bundle to the
 * changes since the head that review read (the record's ancestor when no head
 * was kept); any other run reviews the whole pull
 * request. A delta that cannot be written leaves the whole bundle.
 */
const narrowToDelta = (context: FlowContext, bundle: string): void => {
  const plan = context.state.tier;
  // A delta seeded by a record whose chain ran a PR review, else the older
  // specialist record the plan found.
  const since =
    plan?.tier === 'delta' && plan.isPrReviewed ?
      {...plan, ancestor: plan.prReviewedHead ?? plan.ancestor}
    : plan?.prReviewSince;

  if (since === undefined) return;

  // Read now, not at planning: the run's own fixes have committed since, and
  // may have touched paths the plan did not list.
  const paths = branchChangesSince(context, since.ancestor);

  // With no path, the diff below would cover the whole range, base and all.
  if (paths === undefined || paths.length === 0) return;

  const scope = writeReviewScope(context, {
    from: since.ancestor,
    label: 'pr-review',
    paths,
    // The reviewer is never handed one that must stay unpublished.
    priorFindings: since.priorFindings.filter(
      (finding) => finding.unpublished !== true
    ),
    to: 'HEAD',
  });
  const delta =
    scope === undefined ? undefined : (
      context.effects.readFile(scope.contextFile)
    );

  if (delta === undefined) return;

  const head = since.ancestor.slice(0, 9);

  context.effects.writeFile(path.join(bundle, 'diff.patch'), delta);
  context.effects.writeFile(
    path.join(bundle, 'changed-files.txt'),
    `${paths.join('\n')}\n`
  );
  context.effects.appendFile(
    path.join(bundle, 'spec.md'),
    `\n\nThis review covers only the changes since ${head}: an earlier run reviewed the pull request up to it. Each hunk in diff.patch is shown with its whole enclosing function or section.\n`
  );
  logEvent(context, {kind: 'pr-review-narrowed', since: head});
};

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
    const detail = `${built.stdout}${built.stderr}`.trim().slice(0, 200);

    throw new AuditStop(
      'parked',
      `the PR review bundle failed (exit ${built.exitCode}): ${detail}`
    );
  }

  // The bundle's spec is the issues' text; the audit judges against the brief.
  const brief = context.effects.readFile(context.briefFile) ?? '';

  context.effects.writeFile(path.join(bundle, 'spec.md'), brief);
  narrowToDelta(context, bundle);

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
    throw new AuditStop(
      'parked',
      `the tree could not be snapshotted for the PR review: ${snapshot.detail}`.slice(
        0,
        280
      )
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
    throw new AuditStop(
      'parked',
      `the PR reviewer changed the tree: ${compared.detail}`.slice(0, 280)
    );
  }

  return parseArray(context.effects.readFile(output) ?? '');
};

/** Runs the PR review; parks on a failed bundle, a moved tree, or no array twice. */
export const runPrReview = async (context: FlowContext): Promise<Finding[]> => {
  const directory = makeTempDirectory(context, 'the PR review');
  // The head the bundle holds, which the record keeps for the next PR review.
  const head = git(context, 'rev-parse', 'HEAD');
  const reviewedHead = head.exitCode === 0 ? head.stdout.trim() : '';
  const bundle = await timeStage(context, 'PR review bundle', () =>
    buildBundle(context, directory)
  );

  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    // Attempts are sequential on purpose: the second runs only after the first
    // wrote nothing.
    // eslint-disable-next-line no-await-in-loop -- a retry follows the failure
    const raw = await attemptReview(context, {bundle, directory}, attempt);

    if (raw !== undefined) {
      // It reads the same files on its own, so it can report a carried
      // unpublished one again.
      const findings = markSecurityByFile(
        addFindings(context, 'pr-review', raw),
        new Set(carriedUnpublishedFiles(context.state.tier))
      );

      // A review whose head `git rev-parse` could not read claims no coverage:
      // the next one would start at this run's record and skip what led up to it.
      if (reviewedHead !== '') {
        context.state.isPrReviewed = true;
        context.state.prReviewedHead = reviewedHead;
      }

      logEvent(context, {findings: findings.length, kind: 'pr-review'});

      return findings;
    }
  }

  throw new AuditStop(
    'parked',
    'the PR reviewer wrote no findings array twice'
  );
};
