import {authoredLines} from './authored-lines.js';
import {autonomyFacts} from './autonomy.js';
import {emptyBriefLine} from './comment-sources.js';
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {
  removeChildSettings,
  writeChildIsolation,
  writeReadOnlySettings,
} from './isolation.js';
import {acceptableStopping} from './leftover-settle.js';
import type {ModelContext} from './model.js';
import {AuditStop, callModel, deadlineSecondsFor} from './model.js';
import {reportedLeftovers} from './parked-minors.js';
import type {AuditOptions, Preflight} from './preflight.js';
import {priceCalls} from './price-calls.js';
import {createProgress, stageOf} from './progress.js';
import {publishVerdict} from './publish.js';
import {publicCalls} from './run-security.js';
import {isRecordedPreexisting} from './security-record.js';
import type {AuditFlow, AuditSession} from './session.js';
import {runUntilSignal, tracked} from './session.js';
import type {
  AuditState,
  Finding,
  ModelCallRecord,
  RecordVerdict,
} from './state.js';
import {appendEvent, emptyAuditState} from './state.js';
import {owedSuiteLine} from './suite-owed.js';
import {refreshTestRows, seedTestRows} from './worthiness-recorded.js';

export const EXIT = {
  clean: 0,
  driverFailure: 1,
  interrupted: 4,
  parked: 3,
  refused: 2,
} as const;

/**
 * Whole seconds from `startedAt` to `nowMs`, never negative: a clock that
 * stepped back mid-run would otherwise leave a time the record refuses.
 */
export const elapsedSeconds = (startedAt: number, nowMs: number): number =>
  Math.max(0, Math.round((nowMs - startedAt) / 1000));

/** The offer line a default audit prints before its verdict line. */
export const offerLine = (state: AuditState): string | undefined => {
  const signal = state.specialistAuditSignal;

  if (state.route !== 'default' || signal === undefined) return undefined;

  return signal.isFired ?
      `specialist audit offered: ${signal.reasons.join('; ')}`
    : 'specialist audit not offered';
};

/**
 * How many security findings the run recorded, since the merge base already has
 * them, and the local file with their detail and proof: a clean verdict would
 * otherwise hide that a person still has them to rule on.
 */
const preexistingLine = (
  findings: readonly Finding[],
  securityRecord: string | undefined
): string | undefined => {
  const count = findings.filter(isRecordedPreexisting).length;

  if (count === 0 || securityRecord === undefined) return undefined;

  return `${count} security ${count === 1 ? 'finding' : 'findings'} the merge base already has, recorded and not fixed: ${securityRecord}`;
};

type Stop = {
  /** A driver error's raw message: for the local event and stderr only. */
  detail?: string;
  exitCode: number;
  /** See `AuditStop`. */
  isReasonShown?: boolean;
  /** See `AuditStop`. */
  isUnfinishedOnly?: boolean;
  reason: string;
  stopping: readonly Finding[];
  verdict: RecordVerdict;
};

// The record, comment and status publish the reason, and a driver error's
// message carries raw command output.
const DRIVER_ERROR_REASON = 'driver error: details recorded locally';

const stopFor = (error: unknown): Stop => {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof AuditStop) {
    return {
      exitCode: EXIT[error.verdict],
      isReasonShown: error.isReasonShown,
      isUnfinishedOnly: error.isUnfinishedOnly,
      reason: message,
      stopping: error.stopping,
      verdict: error.verdict,
    };
  }

  return {
    detail: message.slice(0, 1000),
    exitCode: EXIT.driverFailure,
    isUnfinishedOnly: true,
    reason: DRIVER_ERROR_REASON,
    stopping: [],
    verdict: 'parked',
  };
};

/** The run inside its temp root: `effects` start every process with the root as `TMPDIR` and `CLAUDE_CODE_TMPDIR`. */
export const auditInRoot = async (
  effects: Effects,
  {
    flow,
    options,
    preflight,
    temporaryRoot,
  }: {
    flow: AuditFlow;
    options: AuditOptions;
    preflight: Preflight;
    temporaryRoot: string;
  }
): Promise<number> => {
  const startedAt = effects.now().getTime();

  appendEvent(effects, preflight.auditFolder, {
    base: preflight.base,
    head: preflight.preAuditHead,
    kind: 'start',
    pr: options.pr,
  });

  const calls: ModelCallRecord[] = [];
  const model: ModelContext = {
    auditFolder: preflight.auditFolder,
    children: new Set(),
    effects,
    machineryRoot: preflight.machineryRoot,
    onRecord: (record) => {
      calls.push(record);
    },
    readOnlySettingsFile: '',
    root: options.root,
    writeSettingsFile: '',
  };

  const progress = createProgress({
    auditFolder: preflight.auditFolder,
    costSoFar: () => calls.reduce((sum, call) => sum + call.cliCostUsd, 0),
    effects,
    isVerbose: options.isProgress,
    root: options.root,
  });
  const session: AuditSession = {
    call: async (spec) => {
      progress.stage(stageOf(spec.label));

      return tracked(session, async () =>
        callModel(model, {
          ...spec,
          deadlineSeconds: deadlineSecondsFor(spec.kind),
        })
      );
    },
    calls,
    effects: {
      ...effects,
      runAsync: async (command, args, runOptions) =>
        tracked(session, async () =>
          effects.runAsync(command, args, {
            ...runOptions,
            children: model.children,
          })
        ),
    },
    isInterrupted: false,
    isStopped: false,
    model,
    options,
    pendingCalls: new Set(),
    preflight,
    stage: progress.stage,
    state: {
      ...emptyAuditState(),
      // Before any setup step, so a run that fails in one still publishes as
      // unattended, with the steps a person needs.
      ...autonomyFacts({
        effects,
        machineryRoot: preflight.machineryRoot,
        root: options.root,
      }),
    },
    temporaryRoot,
  };
  let stop: Stop = {
    exitCode: EXIT.clean,
    reason: '',
    stopping: [],
    verdict: 'clean',
  };

  try {
    // First, so a setup step that throws, or an interrupted run, still records
    // them.
    seedTestRows({
      effects,
      mainRoot: options.mainRoot,
      pr: options.pr,
      state: session.state,
    });
    Object.assign(
      model,
      writeChildIsolation(effects, {
        auditFolder: preflight.auditFolder,
        machineryRoot: preflight.machineryRoot,
        mainRoot: options.mainRoot,
      })
    );
    model.readOnlySettingsFile = writeReadOnlySettings(effects, {
      auditFolder: preflight.auditFolder,
      machineryRoot: preflight.machineryRoot,
      mainRoot: options.mainRoot,
      root: options.root,
    });
    await runUntilSignal(session, flow);
  } catch (error: unknown) {
    stop = stopFor(error);
    appendEvent(effects, preflight.auditFolder, {kind: 'stop', ...stop});

    if (stop.detail !== undefined) {
      process.stderr.write(`gaia audit: driver error: ${stop.detail}\n`);
    }
  }

  removeChildSettings(effects, preflight.auditFolder);

  // A pending post landing after the verdict's status would replace it.
  await progress.stop();

  // A finished run still owes its verdict, with the rows as they stand.
  try {
    refreshTestRows({
      auditFolder: preflight.auditFolder,
      effects,
      machineryRoot: preflight.machineryRoot,
      root: options.root,
      runFolder: preflight.runFolder,
      state: session.state,
    });
  } catch (error: unknown) {
    appendEvent(effects, preflight.auditFolder, {
      detail: String(error),
      kind: 'worthiness-refresh-failed',
    });
  }

  const head = effects
    .run('git', ['-C', options.root, 'rev-parse', 'HEAD'])
    .stdout.trim();
  const summary: AuditSummary = {
    ...session.state,
    calls: publicCalls(calls, session.state.findings),
    head,
    isAuthored: authoredLines({
      base: preflight.base,
      effects,
      root: options.root,
      state: session.state,
    }),
    isLoopRequested: options.isLoop,
    isReasonShown: stop.isReasonShown,
    isSpecialistRequested: options.isSpecialist,
    isUnfinishedOnly: stop.isUnfinishedOnly,
    leftovers: reportedLeftovers(session.state),
    pricedCalls: priceCalls(
      {
        effects,
        machineryRoot: preflight.machineryRoot,
        mainRoot: options.mainRoot,
        root: options.root,
      },
      calls,
      effects.now().toISOString().slice(0, 10)
    ),
    reason: stop.reason,
    stoppingFindings: acceptableStopping(
      stop.stopping,
      session.state.findings,
      session.state
    ),
    verdict: stop.verdict,
    wallSeconds: elapsedSeconds(startedAt, effects.now().getTime()),
  };
  let {exitCode} = stop;
  let verdict: 'publish-failed' | RecordVerdict = stop.verdict;
  let securityRecord: string | undefined;

  try {
    ({securityRecord, verdict} = publishVerdict(
      {
        auditFolder: preflight.auditFolder,
        base: preflight.base,
        driver: options.recordedDriver ?? options.driver,
        effects,
        machineryRoot: preflight.machineryRoot,
        mainRoot: options.mainRoot,
        pr: options.pr,
        root: options.root,
        settleStatus: progress.settle,
      },
      summary
    ));
    if (verdict === 'parked' && exitCode === EXIT.clean) exitCode = EXIT.parked;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);

    appendEvent(effects, preflight.auditFolder, {
      kind: 'publish-failed',
      message,
    });
    process.stderr.write(`gaia audit: publishing failed: ${message}\n`);
    exitCode = EXIT.driverFailure;
    // The publish may have stopped after the status (a failed `gh pr ready`
    // leaves a clean status on a draft), so the line never claims the verdict
    // was handed off.
    verdict = 'publish-failed';
  }

  await progress.clear();

  const emptyBrief = emptyBriefLine(summary);

  if (emptyBrief !== undefined) {
    process.stderr.write(`gaia audit: ${emptyBrief}\n`);
  }

  const preexisting = preexistingLine(session.state.findings, securityRecord);

  if (preexisting !== undefined) process.stdout.write(`${preexisting}\n`);

  const owedSuite = owedSuiteLine(
    {effects, mainRoot: options.mainRoot, pr: options.pr, root: options.root},
    session.state
  );

  if (owedSuite !== undefined) process.stdout.write(`${owedSuite}\n`);

  const offer = offerLine(session.state);

  if (offer !== undefined) process.stdout.write(`${offer}\n`);

  process.stdout.write(`audit ${verdict} head ${head}\n`);

  return exitCode;
};
