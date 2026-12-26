/**
 * The build-cost block the audit writes into the PR body: the build's own
 * cost from `usage.sh pr --line` on the branch the pull request is linked to,
 * or else its head branch, with the audit's child sessions excluded.
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {scrubForGitHub} from './comment.js';
import {runBounded} from './gate.js';
import type {PublishContext} from './publish.js';
import type {ModelCallRecord} from './state.js';
import {appendEvent} from './state.js';
import {GH_TIMEOUT_SECONDS, succeeded} from './step-helpers.js';

export const BUILD_COST_START = '<!-- gaia-build-cost:start -->';

export const BUILD_COST_END = '<!-- gaia-build-cost:end -->';

// `--line` flushes nothing, so it takes no lock; a stalled jq would still hang publish
// with no verdict posted. Two minutes is well past a normal readout.
const USAGE_TIMEOUT_SECONDS = 120;

// Tail of the marker lines kept in the run log beside the matched error line.
const MARKER_TAIL_CHARACTERS = 1000;

/** The PR body with the build-cost block replaced, or appended once. */
export const withBuildCost = (body: string, block: string): string => {
  const start = body.indexOf(BUILD_COST_START);
  const end = body.indexOf(BUILD_COST_END, start);

  if (start === -1 || end === -1) return `${body.trimEnd()}\n\n${block}\n`;

  return `${body.slice(0, start)}${block}${body.slice(end + BUILD_COST_END.length)}`;
};

// `usage.sh` prints a refused flag or argument as `usage <subcommand>: ...` on
// stderr and still exits 0.
const USAGE_ERROR_LINE = /^usage(?: [a-z-]+)?: .*$/m;

const USAGE_INACTIVE_PREFIX = 'usage tracking inactive';

// `usage.sh pr --line` prints this instead of a zero figure it knows is low.
const NOT_RECORDED_PREFIX = 'Not yet recorded:';

// A small real total rounds to this too, so only the JSON view settles it. The
// view is a second full readout, so no other figure asks for it.
const MAY_BE_ZERO = /^(?:At least )?0\.0M tokens/;

const READOUT_FAILED =
  "Unavailable: the usage readout failed; its error is in the audit's run log.";

const NOT_ONE_SENTENCE =
  'usage readout printed something other than one sentence';

// `--line` prints one sentence ending in a period. A merge-base copy older
// than `pr --line` accepts the flag as a global one, ignores it for `pr`, and
// prints the multi-line cost box with exit 0 and no error line.
const isOneSentence = (stdout: string): boolean =>
  !stdout.includes('\n') && stdout.endsWith('.');

const isUnexpectedFigure = (stdout: string): boolean =>
  stdout !== '' &&
  !stdout.startsWith(USAGE_INACTIVE_PREFIX) &&
  !isOneSentence(stdout);

const isReadoutFailed = (usage: ProcessResult): boolean =>
  usage.exitCode !== 0 ||
  USAGE_ERROR_LINE.test(usage.stderr) ||
  isUnexpectedFigure(usage.stdout.trim());

const BRANCH_REFUSED_LINE = /^usage pr: --branch names no feature branch$/m;

// Empty with nothing wrong: no edge or merge row resolved a branch, or the one
// they named holds no spend (an older usage.sh prints a zero figure instead).
const isNoRecord = (usage: ProcessResult): boolean =>
  usage.stdout.trim() === '' && !isReadoutFailed(usage);

const isNotYetRecorded = (usage: ProcessResult): boolean =>
  usage.exitCode === 0 && usage.stdout.startsWith(NOT_RECORDED_PREFIX);

const isFigure = (usage: ProcessResult): boolean => {
  const stdout = usage.stdout.trim();

  return (
    usage.exitCode === 0 &&
    isOneSentence(stdout) &&
    !stdout.startsWith(USAGE_INACTIVE_PREFIX) &&
    !isNotYetRecorded(usage)
  );
};

// Undefined when the view could not be read, which proves nothing about spend.
const spendTotal = (view: ProcessResult): number | undefined => {
  if (view.exitCode !== 0) return undefined;

  try {
    const parsed = JSON.parse(view.stdout) as {sum?: {total?: number}};

    return parsed.sum?.total;
  } catch {
    return undefined;
  }
};

const buildCostFigure = (usage: ProcessResult): string => {
  // A readout exits 0 whatever it found, so any other exit is a failure, and
  // one cut off at the deadline (exit 124) or failing after its printf may
  // already have printed a figure that must not be published.
  if (usage.exitCode !== 0) return READOUT_FAILED;

  const stdout = usage.stdout.trim();

  if (stdout.startsWith(USAGE_INACTIVE_PREFIX)) {
    return 'Unavailable: usage tracking is inactive on the auditing machine.';
  }

  if (stdout !== '') return isOneSentence(stdout) ? stdout : READOUT_FAILED;

  if (isReadoutFailed(usage)) return READOUT_FAILED;

  return 'Unavailable: the usage ledger holds no record for this pull request.';
};

// Which branch a readout asked for: the one the ledger links to the pull
// request, or the pull request's head branch.
type Readout = 'head' | 'linked';

// Why a figure is low or missing stays in the run log; the body carries the
// figure. A failed readout is always logged, so the body's pointer at the run
// log is never empty, and its error line survives a long marker tail.
const logUsageMarkers = (
  context: PublishContext,
  readout: Readout,
  usage: ProcessResult
): void => {
  const markers = usage.stderr.trim();

  if (markers === '' && !isReadoutFailed(usage)) return;

  const errorLine =
    USAGE_ERROR_LINE.exec(usage.stderr)?.[0] ??
    (isUnexpectedFigure(usage.stdout.trim()) ? NOT_ONE_SENTENCE : undefined);

  appendEvent(context.effects, context.auditFolder, {
    ...(errorLine === undefined ? {} : {error: errorLine}),
    exit_code: usage.exitCode,
    kind: 'build-cost-markers',
    markers: markers.slice(-MARKER_TAIL_CHARACTERS),
    readout,
  });
};

type ReadUsage = (
  branchArguments: readonly string[],
  format?: '--json' | '--line'
) => ProcessResult;

// One readout, its markers logged. A merge-base usage.sh can print a figure for
// a branch with no spend, so a figure whose view totals zero becomes no record.
const readBuildCost = (
  context: PublishContext,
  readUsage: ReadUsage,
  branchArguments: readonly string[]
): ProcessResult => {
  const {auditFolder, effects} = context;
  const readout: Readout = branchArguments.length === 0 ? 'linked' : 'head';
  const usage = readUsage(branchArguments);

  logUsageMarkers(context, readout, usage);

  if (!isFigure(usage) || !MAY_BE_ZERO.test(usage.stdout.trim())) return usage;

  const view = readUsage(branchArguments, '--json');
  const total = spendTotal(view);

  if (total === undefined) {
    appendEvent(effects, auditFolder, {
      error: view.stderr.trim(),
      exit_code: view.exitCode,
      kind: 'build-cost-view-failed',
      readout,
    });
  }

  if (total !== 0) return usage;

  appendEvent(effects, auditFolder, {
    figure: usage.stdout.trim(),
    kind: 'build-cost-zero-dropped',
    readout,
  });

  return {...usage, stdout: ''};
};

// The head branch's readout, or undefined when it adds nothing. Never for a
// fork, whose branch name can match an unrelated local one. It is a second
// readout rather than a usage.sh flag because usage.sh runs from the merge
// base, where a new flag is refused.
const headBranchUsage = (
  context: PublishContext,
  readUsage: ReadUsage
): ProcessResult | undefined => {
  const {auditFolder, effects, pr} = context;
  const lookup = runBounded(context, GH_TIMEOUT_SECONDS, [
    'gh',
    'pr',
    'view',
    String(pr),
    '--json',
    'headRefName,isCrossRepository',
    '--jq',
    'if .isCrossRepository then "" else .headRefName end',
  ]);

  // A failed lookup only loses the fallback, so publish goes on.
  if (lookup.exitCode !== 0) {
    appendEvent(effects, auditFolder, {
      error: lookup.stderr.trim(),
      exit_code: lookup.exitCode,
      kind: 'build-cost-head-lookup-failed',
    });

    return undefined;
  }

  const headBranch = lookup.stdout.trim();

  if (headBranch === '') return undefined;

  const usage = readBuildCost(context, readUsage, ['--branch', headBranch]);

  // A head branch named like the default branch is refused, not failed.
  return BRANCH_REFUSED_LINE.test(usage.stderr) ? undefined : usage;
};

/** Writes the build-cost block into the PR body. */
export const replaceBuildCost = (
  context: PublishContext,
  calls: readonly ModelCallRecord[]
): void => {
  const {auditFolder, effects, machineryRoot, pr} = context;
  const excluded = path.join(auditFolder, 'child-sessions.txt');

  effects.writeFile(
    excluded,
    calls
      .map((call) => call.sessionId)
      .filter((id) => id !== '')
      .map((id) => `${id}\n`)
      .join('')
  );

  const readUsage = (
    branchArguments: readonly string[],
    format: '--json' | '--line' = '--line'
  ): ProcessResult =>
    runBounded(context, USAGE_TIMEOUT_SECONDS, {
      argv: [
        'bash',
        path.join(machineryRoot, '.gaia/scripts/usage.sh'),
        'pr',
        String(pr),
        ...branchArguments,
        '--exclude-sessions',
        excluded,
        format,
      ],
      // The driver inherits the session id of the session that started it,
      // which may still be writing its transcript. The readout names no
      // session, so no copy of usage.sh can flush that one as finished.
      env: {...process.env, CLAUDE_CODE_SESSION_ID: undefined},
    });

  let usage = readBuildCost(context, readUsage, []);

  // The recorded link is read first: a branch pushed under another name has its
  // spend under the local one. The head name fills in only when that yields no
  // figure, and a not-yet-recorded sentence yields to nothing but a figure.
  if (isNoRecord(usage) || isNotYetRecorded(usage)) {
    const headUsage = headBranchUsage(context, readUsage);

    if (headUsage && (isNoRecord(usage) || isFigure(headUsage))) {
      usage = headUsage;
    }
  }

  const figure = buildCostFigure(usage);
  const block = `${BUILD_COST_START}\n## Build cost\n\n${scrubForGitHub(context, figure)} The audit's own cost is in its comment.\n${BUILD_COST_END}`;
  // Read after the usage readout, so a body edit made during it survives.
  const view = succeeded(
    'gh pr view',
    runBounded(context, GH_TIMEOUT_SECONDS, [
      'gh',
      'pr',
      'view',
      String(pr),
      '--json',
      'body',
      '--jq',
      '.body',
    ])
  );

  const bodyFile = path.join(auditFolder, 'pr-body.md');

  effects.writeFile(
    bodyFile,
    withBuildCost(view.stdout.replace(/\n$/, ''), block)
  );

  succeeded(
    'gh pr edit',
    runBounded(context, GH_TIMEOUT_SECONDS, [
      'gh',
      'pr',
      'edit',
      String(pr),
      '--body-file',
      bodyFile,
    ])
  );
};
