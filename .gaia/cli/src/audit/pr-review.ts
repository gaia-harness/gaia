/**
 * The PR review: one read-only reviewer over a bundle of the pull request,
 * with the brief standing in as its spec. Its findings take the same
 * path as the code review's. A finding about the PR body stays in the list;
 * the fix step records it.
 */
import path from 'node:path';
import {AuditStop, unfinishedPark} from './audit-stop.js';
import {rerunStep} from './call-retry.js';
import {guardDenialsFile} from './isolation.js';
import type {CallResult} from './model.js';
import {deadlineSecondsFor, readPrompt} from './model.js';
import {buildBundle, DESIGN_CHOICES_COPY, script} from './pr-review-bundle.js';
import type {PrReviewReport} from './pr-review-report.js';
import {
  isUsable,
  readReport,
  restartLines,
  stopReason,
  withEarlier,
} from './pr-review-report.js';
import {
  minorLimits,
  notePart,
  recordOnlyPart,
  wordingRepair,
} from './prompt-parts.js';
import {isCarried} from './re-report.js';
import {addFindings} from './review.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {callFiles, callStep, git, makeTempDirectory} from './step-helpers.js';

const PR_REVIEW_KIND = 'pr-review';

/** The park reason when the reviewer's guard saw the tree change. */
export const PR_REVIEWER_CHANGED_TREE = 'the PR reviewer changed the tree';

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
 * The files the driver and the calls beside this one write during the review's
 * model call: the files of the call's `steps` and of the calls that may run
 * beside it, the log their guard hook writes a refused command to, and the event
 * rows `callModel` appends. Nothing wider.
 */
const driverFiles = (
  context: FlowContext,
  steps: readonly string[],
  stepsBeside: readonly string[]
): string[] => [
  ...callFiles(context.auditFolder, [...steps, ...stepsBeside]),
  ...(context.beside?.files ?? []),
  ...(stepsBeside.length === 0 ? [] : [guardDenialsFile(context.auditFolder)]),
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
    step: string;
    stepsBeside: readonly string[];
  },
  previous?: PrReviewReport
): Promise<PrReviewReport & {stop?: AuditStop}> => {
  const attempt = previous === undefined ? 1 : 2;
  const before = path.join(paths.directory, `guard-before-${attempt}.json`);
  const after = path.join(paths.directory, `guard-after-${attempt}.json`);
  const output = path.join(paths.directory, 'pr-review.json');
  // Where the second call reads what the first one reported.
  const previousReport = path.join(paths.directory, 'pr-review-first.json');
  const step = `${paths.step}-${attempt}`;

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
    ...driverFiles(context, [step, rerunStep(step)], paths.stepsBeside).flatMap(
      (file) => ['--exempt', file]
    ),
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
    ...notePart(context),
    ...recordOnlyPart(context),
    ...wordingRepair(context),
    ...(paths.recheck === undefined ? [] : [paths.recheck]),
    `Time limit: ${deadlineSecondsFor(PR_REVIEW_KIND)} seconds`,
    ...(previous === undefined ? [] : restartLines(previous, previousReport)),
  ].join('\n');
  // A second call cut off before it copied the first one's findings loses none.
  // One with findings and no marker had weighed them all, whatever cut it off
  // then; an empty one may never have started its report.
  const keepingEarlier = (report: PrReviewReport): PrReviewReport =>
    isUsable(report) || (!report.isUnfinished && report.findings.length > 0) ?
      report
    : {
        ...report,
        findings: withEarlier(report.findings, cutOff?.findings ?? []),
      };

  let result: CallResult;

  try {
    result = await callStep(context, {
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
  } catch (error: unknown) {
    if (!(error instanceof AuditStop)) throw error;

    return {
      ...keepingEarlier(readReport(context.effects.readFile(output) ?? '', {})),
      stop: error,
    };
  }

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

    throw unfinishedPark(PR_REVIEWER_CHANGED_TREE);
  }

  return keepingEarlier(
    readReport(context.effects.readFile(output) ?? '', result)
  );
};

/** What the PR review answered, before any of it is recorded. */
export type PrReviewAnswer = {
  /** It read only the changes since an earlier PR review. */
  isNarrowed: boolean;
  raw: readonly unknown[];
  /** The head the bundle holds; empty when git could not read it. */
  reviewedHead: string;
  /** This read's step, which is the source of what it found. */
  step: string;
  /** Set when the review never finished: `raw` is only what it had reported, and the audit stops on this. */
  stop?: AuditStop;
};

/** A rejection that still holds what the first of two reviewer calls reported. */
type KeptStop = AuditStop & {kept?: PrReviewAnswer};

/**
 * Runs the PR review and records nothing; parks on a failed bundle or a moved
 * tree. A review with no finished report is made once more, from the report the
 * first one left, unless the call's own retry is already spent; still
 * unfinished, the answer carries the stop. `stepsBeside` are the call steps of
 * the calls that may run at the same time. `step` names this read's own calls: a
 * second read in one run needs another, or it overwrites the first one's call
 * files.
 */
export const readPrReview = async (
  context: FlowContext,
  {
    step = 'pr-review',
    stepsBeside = [],
  }: {step?: string; stepsBeside?: readonly string[]} = {}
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
    step,
    stepsBeside,
  };
  const isNarrowed = recheck !== undefined;
  const first = await attemptReview(context, paths);
  let last = first;

  if (first.stop === undefined && !isUsable(first) && !first.isRetried) {
    try {
      last = await attemptReview(context, paths, first);
    } catch (error: unknown) {
      if (!(error instanceof AuditStop)) throw error;

      // A reviewer that changed the tree is thrown on: the call beside this one
      // reads that rejection to keep its own answer.
      if (error.message === PR_REVIEWER_CHANGED_TREE) {
        const kept: PrReviewAnswer = {
          isNarrowed,
          raw: first.findings,
          reviewedHead,
          step,
          stop: error,
        };

        throw Object.assign(error, {kept});
      }

      last = {...first, stop: error};
    }
  }

  const answer = {isNarrowed, raw: last.findings, reviewedHead, step};
  const stop =
    last.stop ??
    (isUsable(last) ? undefined : unfinishedPark(stopReason(last)));

  return stop === undefined ? answer : {...answer, stop};
};

/** Adds the PR review's findings to the audit's state and, unless it stopped unfinished, marks the review done. */
export const recordPrReview = (
  context: FlowContext,
  {raw, reviewedHead, step, stop}: PrReviewAnswer
): Finding[] => {
  const findings = addFindings(context, step, raw);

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

/** Records what a `readPrReview` rejection still holds; nothing for any other failure. */
export const recordKeptFindings = (
  context: FlowContext,
  failure: unknown
): Finding[] => {
  const kept =
    failure instanceof AuditStop ? (failure as KeptStop).kept : undefined;

  return kept === undefined ? [] : recordPrReview(context, kept);
};

/** `readPrReview`, then `recordPrReview`; throws the stop of a review that never finished. */
export const runPrReview = async (context: FlowContext): Promise<Finding[]> => {
  const answer = await readPrReview(context).catch((error: unknown) => {
    recordKeptFindings(context, error);

    throw error;
  });
  const findings = recordPrReview(context, answer);

  if (answer.stop !== undefined) throw answer.stop;

  return findings;
};
