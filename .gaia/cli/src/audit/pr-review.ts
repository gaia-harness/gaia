/**
 * The PR review: one read-only reviewer over a bundle of the pull request,
 * with the brief standing in as its spec. Its findings take the same
 * path as the code review's. A finding about the PR body stays in the list;
 * the fix step records it.
 */
import path from 'node:path';
import {rerunStep} from './call-retry.js';
import {minorLimits} from './minor-limits.js';
import type {AuditStop} from './model.js';
import {deadlineSecondsFor, readPrompt, unfinishedPark} from './model.js';
import type {PrReviewReport} from './pr-review-report.js';
import {
  isUsable,
  readReport,
  restartLines,
  stopReason,
} from './pr-review-report.js';
import {isCarried} from './re-report.js';
import {recheckRunFindings, writeReviewScope} from './review-scope.js';
import {addFindings} from './review.js';
import {holdsSecurity} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, PR_BODY_FILE, timeStage} from './state.js';
import {callStep, git, makeTempDirectory} from './step-helpers.js';
import {branchChangesSince} from './tier-paths.js';
import {DELTA_PROMPT} from './tier.js';

const PR_REVIEW_KIND = 'pr-review';

const script = (context: FlowContext, name: string): string =>
  path.join(context.machineryRoot, '.gaia/scripts', name);

/**
 * A narrow run whose earlier records ran a PR review narrows the bundle to
 * the changes since the head that review read, and returns the re-check
 * instruction the reviewer's prompt takes. Any other run, and a run that
 * holds a security finding, reviews the whole pull request, as does one whose
 * delta cannot be written.
 */
const narrowToDelta = (
  context: FlowContext,
  bundle: string
): string | undefined => {
  const plan = context.state.tier;

  if (
    plan === undefined ||
    plan.tier === 'full' ||
    plan.prReviewedHead === undefined ||
    holdsSecurity(context.state.findings)
  ) {
    return;
  }

  const since = plan.prReviewedHead;
  // Read now, not at planning: a fix of this run may have committed since.
  const paths = branchChangesSince(context, since);

  // With no path the delta would be empty, so the whole pull request is read.
  if (paths === undefined || paths.length === 0) return;

  const scope = writeReviewScope(context, {
    from: since,
    label: 'pr-review',
    paths,
    priorFindings: [
      ...recheckRunFindings(context.state.findings),
      // Only this reviewer can see the body the seed's findings are about.
      ...plan.priorFindings.filter((finding) => finding.file === PR_BODY_FILE),
    ],
    to: 'HEAD',
  });
  const delta =
    scope === undefined ? undefined : (
      context.effects.readFile(scope.contextFile)
    );

  if (scope === undefined || delta === undefined) return;

  const head = since.slice(0, 9);
  // Copied into the bundle: the reviewer may not read the audit folder.
  const priorFindingsFile = path.join(bundle, 'prior-findings.json');
  const diffFile = path.join(bundle, 'diff.patch');

  context.effects.writeFile(
    priorFindingsFile,
    context.effects.readFile(scope.priorFindingsFile) ?? '[]\n'
  );
  context.effects.writeFile(diffFile, delta);
  context.effects.writeFile(
    path.join(bundle, 'changed-files.txt'),
    `${paths.join('\n')}\n`
  );
  // bundle.md, which the reviewer reads first, says diff.patch is the diff
  // from the merge base; the reviewer's definition says this closing line
  // overrides it.
  context.effects.appendFile(
    path.join(bundle, 'bundle.md'),
    `\ndiff.patch and changed-files.txt start at ${head}, not at the merge base above.\n`
  );
  context.effects.appendFile(
    path.join(bundle, 'spec.md'),
    `\n\nThis review covers only the changes since ${head}: an earlier run reviewed the pull request up to it. Each hunk in diff.patch is shown with its whole enclosing function or section.\n`
  );
  logEvent(context, {kind: 'pr-review-narrowed', since: head});

  return readPrompt(context, DELTA_PROMPT, {
    CONTEXT_FILE: diffFile,
    PRIOR_FINDINGS_FILE: priorFindingsFile,
  }).trim();
};

// Copied into the bundle: the reviewer may not read the audit folder.
const DESIGN_CHOICES_COPY = 'design-choices.md';

const buildBundle = (
  context: FlowContext,
  directory: string
): {bundle: string; recheck: string | undefined} => {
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

    throw unfinishedPark(
      `the PR review bundle failed (exit ${built.exitCode})`
    );
  }

  // The bundle's spec is the issues' text; the audit judges against the brief.
  const brief = context.effects.readFile(context.briefFile) ?? '';

  context.effects.writeFile(path.join(bundle, 'spec.md'), brief);
  context.effects.writeFile(
    path.join(bundle, DESIGN_CHOICES_COPY),
    context.designChoicesFile === undefined ?
      ''
    : (context.effects.readFile(context.designChoicesFile) ?? '')
  );
  const recheck = narrowToDelta(context, bundle);

  return {bundle, recheck};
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
 * The files the driver itself writes during the review's model call: the files
 * of the call's `steps` and of the calls that may run beside it, and the event
 * rows `callModel` appends. Nothing wider.
 */
const driverFiles = (
  context: FlowContext,
  steps: readonly string[]
): string[] => [
  ...steps.flatMap((step) =>
    ['prompt.txt', 'out.json', 'stderr.txt'].map((suffix) =>
      path.join(context.auditFolder, 'calls', `${step}.${suffix}`)
    )
  ),
  path.join(context.auditFolder, 'events.jsonl'),
];

/** One reviewer call between a snapshot and a compare, and the report it left. */
const attemptReview = async (
  context: FlowContext,
  paths: {
    bundle: string;
    directory: string;
    recheck: string | undefined;
    scratch: string;
    stepsBeside: readonly string[];
  },
  previous?: PrReviewReport
): Promise<PrReviewReport> => {
  const attempt = previous === undefined ? 1 : 2;
  const before = path.join(paths.directory, `guard-before-${attempt}.json`);
  const after = path.join(paths.directory, `guard-after-${attempt}.json`);
  const output = path.join(paths.directory, 'pr-review.json');
  // Where the second call reads what the first one reported.
  const previousReport = path.join(paths.directory, 'pr-review-first.json');
  const step = `pr-review-${attempt}`;

  let cutOff = previous;

  // Kept beside the output, never as it: a second call that writes nothing
  // must not be answered by the first one's report.
  const setAside = (report: PrReviewReport): void => {
    cutOff = report;
    context.effects.writeFile(previousReport, report.text);
    context.effects.run('rm', ['-f', '--', output]);
  };

  if (previous !== undefined) setAside(previous);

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
    ...driverFiles(context, [
      step,
      rerunStep(step),
      ...paths.stepsBeside,
    ]).flatMap((file) => ['--exempt', file]),
  ]);

  if (snapshot.exitCode !== 0) {
    logEvent(context, {
      detail: snapshot.detail.slice(0, 500),
      kind: 'pr-review-snapshot-failed',
    });

    throw unfinishedPark('the tree could not be snapshotted for the PR review');
  }

  const prompt = [
    readPrompt(context, 'pr-review', {
      BUNDLE: paths.bundle,
      OUTPUT: output,
      SCRATCH: paths.scratch,
    }),
    ...minorLimits(context, path.join(paths.bundle, DESIGN_CHOICES_COPY)),
    ...(paths.recheck === undefined ? [] : [paths.recheck]),
    `Time limit: ${deadlineSecondsFor(PR_REVIEW_KIND)} seconds`,
    ...(previous === undefined ? [] : restartLines(previous, previousReport)),
  ].join('\n');
  const result = await callStep(context, {
    agent: 'pr-reviewer',
    isFinalTry: previous !== undefined,
    kind: PR_REVIEW_KIND,
    label: 'PR review',
    ownsTimeoutRetry: true,
    prepareRetry: () => {
      const report = readReport(context.effects.readFile(output) ?? '', {});

      setAside(report);

      return [prompt, ...restartLines(report, previousReport)].join('\n');
    },
    prompt,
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

    throw unfinishedPark('the PR reviewer changed the tree');
  }

  const report = readReport(context.effects.readFile(output) ?? '', result);

  // A second call cut off before it copied the first one's findings loses none.
  return isUsable(report) || report.findings.length > 0 ?
      report
    : {...report, findings: cutOff?.findings ?? []};
};

/** What the PR review answered, before any of it is recorded. */
export type PrReviewAnswer = {
  raw: readonly unknown[];
  /** The head the bundle holds; empty when git could not read it. */
  reviewedHead: string;
  /** Set when the review never finished: `raw` is only what it had reported, and the audit stops on this. */
  stop?: AuditStop;
};

/**
 * Runs the PR review and records nothing; parks on a failed bundle or a moved
 * tree. A review with no finished report is made once more, from the report the
 * first one left, unless the call's own retry is already spent; still
 * unfinished, the answer carries the stop. `stepsBeside` are the call steps of
 * the calls that may run at the same time.
 */
export const readPrReview = async (
  context: FlowContext,
  stepsBeside: readonly string[] = []
): Promise<PrReviewAnswer> => {
  const directory = makeTempDirectory(context, 'the PR review');
  // A headless reviewer lists no scratchpad, so it is handed one inside the PR
  // review folder, which the run removes.
  const scratch = makeTempDirectory(
    {...context, temporaryRoot: directory},
    "the PR reviewer's scratch folder"
  );
  // The head the bundle holds, which the record keeps for the next PR review.
  const head = git(context, 'rev-parse', 'HEAD');
  const reviewedHead = head.exitCode === 0 ? head.stdout.trim() : '';
  const {bundle, recheck} = await timeStage(context, 'PR review bundle', () =>
    buildBundle(context, directory)
  );

  const paths = {
    bundle,
    directory,
    recheck,
    scratch,
    stepsBeside,
  };
  const first = await attemptReview(context, paths);
  const last =
    isUsable(first) || first.isRetried ?
      first
    : await attemptReview(context, paths, first);

  if (isUsable(last)) return {raw: last.findings, reviewedHead};

  return {
    raw: last.findings,
    reviewedHead,
    stop: unfinishedPark(stopReason(last)),
  };
};

/** Adds the PR review's findings to the audit's state and, unless it stopped unfinished, marks the review done. */
export const recordPrReview = (
  context: FlowContext,
  {raw, reviewedHead, stop}: PrReviewAnswer
): Finding[] => {
  const findings = addFindings(context, 'pr-review', raw);

  if (stop === undefined) {
    context.state.hasPrReviewRun = true;

    // A head `git rev-parse` could not read claims no coverage.
    if (reviewedHead !== '') context.state.prReviewedHead = reviewedHead;
  }

  logEvent(context, {
    findings: findings.filter((finding) => !isCarried(context, finding)).length,
    kind: 'pr-review',
    ...(stop !== undefined && {isUnfinished: true}),
  });

  return findings;
};

/** `readPrReview`, then `recordPrReview`; throws the stop of a review that never finished. */
export const runPrReview = async (context: FlowContext): Promise<Finding[]> => {
  const answer = await readPrReview(context);
  const findings = recordPrReview(context, answer);

  if (answer.stop !== undefined) throw answer.stop;

  return findings;
};
