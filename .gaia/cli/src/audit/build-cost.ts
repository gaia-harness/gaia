/**
 * The cost block the audit writes into the pull request body: the build's own
 * cost from `usage.sh pr --json` on the branch the pull request is linked to,
 * or else its head branch, with the sessions the run history holds left out,
 * then a row for each run.
 */
import {z} from 'zod';
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {auditLabel} from './comment-format.js';
import type {AuditSummary} from './comment.js';
import type {BuildReadout, TableRun} from './cost-table.js';
import {costTable, withoutTotal} from './cost-table.js';
import {runBounded} from './gate.js';
import type {PublishContext} from './publish.js';
import {readRunEntries, spendSessionId} from './run-record.js';
import {appendEvent} from './state.js';
import {GH_TIMEOUT_SECONDS, parseJson, succeeded} from './step-helpers.js';

export const BUILD_COST_START = '<!-- gaia-build-cost:start -->';

export const BUILD_COST_END = '<!-- gaia-build-cost:end -->';

// The readout flushes nothing, so it takes no lock; a stalled jq would still hang
// publish with no verdict posted. Two minutes is well past a normal readout.
const USAGE_TIMEOUT_SECONDS = 120;

// Tail of the marker lines kept in the run log beside the matched error line.
const MARKER_TAIL_CHARACTERS = 1000;

type BodyContext = Pick<
  PublishContext,
  'auditFolder' | 'effects' | 'pr' | 'root'
>;

// Where the block starts and ends in `body`; undefined when it holds none.
const blockSpan = (body: string): undefined | {end: number; start: number} => {
  const start = body.indexOf(BUILD_COST_START);
  const end = body.indexOf(BUILD_COST_END, start);

  return start === -1 || end === -1 ?
      undefined
    : {end: end + BUILD_COST_END.length, start};
};

/** The PR body with the cost block replaced, or appended once. */
export const withBuildCost = (body: string, block: string): string => {
  const span = blockSpan(body);

  if (span === undefined) return `${body.trimEnd()}\n\n${block}\n`;

  return `${body.slice(0, span.start)}${block}${body.slice(span.end)}`;
};

const readBody = (context: BodyContext): string =>
  succeeded(
    'gh pr view',
    runBounded(context, GH_TIMEOUT_SECONDS, [
      'gh',
      'pr',
      'view',
      String(context.pr),
      '--json',
      'body',
      '--jq',
      '.body',
    ])
  ).stdout.replace(/\n$/, '');

const writeBody = (context: BodyContext, body: string): void => {
  const bodyFile = path.join(context.auditFolder, 'pr-body.md');

  context.effects.writeFile(bodyFile, body);
  succeeded(
    'gh pr edit',
    runBounded(context, GH_TIMEOUT_SECONDS, [
      'gh',
      'pr',
      'edit',
      String(context.pr),
      '--body-file',
      bodyFile,
    ])
  );
};

// `usage.sh` prints a refused flag or argument as `usage <subcommand>: ...` on
// stderr and still exits 0.
const USAGE_ERROR_LINE = /^usage(?: [a-z-]+)?: .*$/m;

const BRANCH_REFUSED_LINE = /^usage pr: --branch names no feature branch$/m;

const NOT_THE_VIEW = 'usage readout printed something other than its JSON view';

// `key` is null when no edge or merge row resolves a branch, and `sum` is then
// absent. `first_spend_at`, `hooks_registered` and `unflushed` are absent from
// a merge-base copy older than them.
const usageViewSchema = z.object({
  active_lower_bound: z.boolean().nullish(),
  active_seconds: z.number().int().nonnegative().nullish(),
  first_spend_at: z.iso.datetime().nullish(),
  hooks_registered: z.boolean().optional(),
  key: z.string().nullable(),
  /** Some of the branch's spend may predate coverage start. */
  lower_bound: z.boolean().optional(),
  sum: z
    .object({
      total: z.number(),
      unpriced: z.array(z.string()),
      // Null when no rate table loads.
      usd: z.number().nullable(),
    })
    .optional(),
  unflushed: z.boolean().optional(),
});

const buildReadoutOf = (usage: ProcessResult): BuildReadout => {
  // A readout exits 0 whatever it found, so any other exit is a failure, and
  // one cut off at the deadline may already have printed its view.
  if (usage.exitCode !== 0) return {missing: 'unavailable'};

  const view = usageViewSchema.safeParse(parseJson(usage.stdout));

  if (!view.success) return {missing: 'unavailable'};

  const {
    active_lower_bound: isActiveLowerBound,
    active_seconds: active,
    first_spend_at: first,
    hooks_registered: isHooksRegistered,
    lower_bound: isLowerBound,
    sum,
    unflushed: isUnflushed,
  } = view.data;

  // A branch the ledger never saw still answers, with a total of zero.
  if (sum === undefined || sum.total === 0) return {missing: 'not recorded'};

  // Spend not yet flushed, or no longer captured, is in no figure.
  const isIncomplete = isUnflushed === true || isHooksRegistered === false;

  return {
    activeSeconds: active ?? undefined,
    dollars: sum.unpriced.length > 0 ? undefined : (sum.usd ?? undefined),
    firstSpendAt: first ?? undefined,
    isActiveMinimum: isIncomplete || isActiveLowerBound === true,
    isCostMinimum: isIncomplete || isLowerBound === true,
  };
};

const isMissing = (
  build: BuildReadout,
  why: 'not recorded' | 'unavailable'
): boolean => 'missing' in build && build.missing === why;

// Which branch a readout asked for: the one the ledger links to the pull
// request, or the pull request's head branch.
type Readout = 'head' | 'linked';

// Why a figure is low or missing stays in the run log; the body carries the
// figure. A failed readout is always logged, and its error line survives a long
// marker tail.
const logUsageMarkers = (
  {auditFolder, effects}: BodyContext,
  readout: Readout,
  usage: ProcessResult
): void => {
  const markers = usage.stderr.trim();
  const isFailed = isMissing(buildReadoutOf(usage), 'unavailable');

  if (markers === '' && !isFailed) return;

  const errorLine =
    USAGE_ERROR_LINE.exec(usage.stderr)?.[0] ??
    (isFailed && usage.exitCode === 0 ? NOT_THE_VIEW : undefined);

  appendEvent(effects, auditFolder, {
    ...(errorLine === undefined ? {} : {error: errorLine}),
    exit_code: usage.exitCode,
    kind: 'build-cost-markers',
    markers: markers.slice(-MARKER_TAIL_CHARACTERS),
    readout,
  });
};

type ReadUsage = (branchArguments: readonly string[]) => ProcessResult;

// The head branch's readout, or undefined when it adds nothing. Never for a
// fork, whose branch name can match an unrelated local one. It is a second
// readout rather than a usage.sh flag because usage.sh runs from the merge
// base, where a new flag is refused.
const headBranchUsage = (
  context: PublishContext,
  readUsage: ReadUsage
): BuildReadout | undefined => {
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

  const usage = readUsage(['--branch', headBranch]);

  logUsageMarkers(context, 'head', usage);

  // A head branch named like the default branch is refused, not failed.
  return BRANCH_REFUSED_LINE.test(usage.stderr) ? undefined : (
      buildReadoutOf(usage)
    );
};

type PublishedRun = Pick<
  AuditSummary,
  | 'calls'
  | 'isLoopRequested'
  | 'isSpecialistRequested'
  | 'route'
  | 'verdict'
  | 'wallSeconds'
>;

/**
 * Writes the cost block into the PR body. Each run's row is read from the run
 * history; the publishing run still gets one, its cost not recorded, when the
 * history could not be written.
 */
export const replaceBuildCost = (
  context: PublishContext,
  published: PublishedRun
): void => {
  const {auditFolder, effects, machineryRoot, pr} = context;
  const {calls, verdict, wallSeconds} = published;
  const excluded = path.join(auditFolder, 'child-sessions.txt');
  const history = readRunEntries(context);
  const runs: TableRun[] = history
    .filter((run) => run.pr === pr)
    .toSorted((first, second) =>
      first.started_at.localeCompare(second.started_at)
    );

  if (!history.some((run) => run.audit_folder === auditFolder)) {
    runs.push({audit: auditLabel(published), wall_seconds: wallSeconds});
  }

  // Every pull request's runs: the readout is keyed by branch, which an earlier
  // pull request may share. This run's own calls too: its history entry may
  // have failed to write.
  const sessions = new Set([
    ...history.flatMap((run) => run.child_sessions ?? []),
    ...calls.map((call) => spendSessionId(call)),
  ]);

  sessions.delete('');
  effects.writeFile(excluded, [...sessions].map((id) => `${id}\n`).join(''));

  const readUsage: ReadUsage = (branchArguments) =>
    runBounded(context, USAGE_TIMEOUT_SECONDS, {
      argv: [
        'bash',
        path.join(machineryRoot, '.gaia/scripts/usage.sh'),
        'pr',
        String(pr),
        ...branchArguments,
        '--exclude-sessions',
        excluded,
        '--json',
      ],
      // The driver inherits the session id of the session that started it,
      // which may still be writing its transcript. The readout names no
      // session, so no copy of usage.sh can flush that one as finished.
      env: {...process.env, CLAUDE_CODE_SESSION_ID: undefined},
    });

  const linkedUsage = readUsage([]);

  logUsageMarkers(context, 'linked', linkedUsage);

  let build = buildReadoutOf(linkedUsage);

  // The recorded link is read first: a branch pushed under another name has its
  // spend under the local one.
  if (isMissing(build, 'not recorded')) {
    build = headBranchUsage(context, readUsage) ?? build;
  }

  const table = costTable({
    build,
    isDone: verdict === 'clean',
    now: effects.now(),
    runs,
  });

  // The body is read after the usage readout, so an edit made during it survives.
  writeBody(
    context,
    withBuildCost(
      readBody(context),
      `${BUILD_COST_START}\n## Cost\n\n${table}\n${BUILD_COST_END}`
    )
  );
};

/**
 * Takes the total out of the cost block as another run starts, or as a publish
 * fails, so only a run that ended clean leaves a total. A failure is logged and
 * stops nothing.
 */
export const resetCostTotal = (
  effects: BodyContext['effects'],
  {pr, root}: Pick<BodyContext, 'pr' | 'root'>,
  {auditFolder}: Pick<BodyContext, 'auditFolder'>
): void => {
  const context = {auditFolder, effects, pr, root};

  try {
    const body = readBody(context);
    const span = blockSpan(body);

    if (span === undefined) return;

    const block = body.slice(span.start, span.end);
    const reset = withoutTotal(block);

    if (reset !== block) writeBody(context, withBuildCost(body, reset));
  } catch (error: unknown) {
    appendEvent(effects, auditFolder, {
      error: String(error),
      kind: 'cost-total-reset-failed',
    });
  }
};
