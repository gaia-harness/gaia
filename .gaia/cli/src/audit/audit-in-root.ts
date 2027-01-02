import {authoredLines} from './authored-lines.js';
import {autonomyFacts} from './autonomy.js';
import {resetCostTotal} from './build-cost.js';
import {closingLines} from './closing-lines.js';
import {emptyBriefLine} from './comment-sources.js';
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {exemptedFiles} from './exempted-files.js';
import {createFindingThreads, finishThreads} from './finding-threads.js';
import {removeChildSettings, writeChildFiles} from './isolation.js';
import {acceptableStopping} from './leftover-settle.js';
import type {ModelContext} from './model.js';
import {reportedLeftovers} from './parked-minors.js';
import type {AuditOptions, Preflight} from './preflight.js';
import {priceCalls} from './price-calls.js';
import {createProgress} from './progress.js';
import {publishVerdict} from './publish.js';
import {recordRunStart, requireRecordFolder, runStartOf} from './run-record.js';
import {publicCalls, withholdsNames} from './run-security.js';
import type {Stop} from './run-stop.js';
import {
  auditedHead,
  EXIT,
  stopFor,
  withLeftCancelled,
  withMovedHead,
} from './run-stop.js';
import {estimateLine, readPastRuns} from './run-tally.js';
import {callInSession} from './session-call.js';
import type {AuditFlow, AuditSession} from './session.js';
import {runUntilSignal, tracked} from './session.js';
import type {AuditState, ModelCallRecord, RecordVerdict} from './state.js';
import {appendEvent, emptyAuditState} from './state.js';
import {setAsideNote} from './tree-check.js';
import {restoreRepairedWeakTests} from './weak-test-report.js';
import {refreshTestRows, seedTestRows} from './worthiness-recorded.js';

/**
 * Whole seconds from `startedAt` to `nowMs`, never negative: a clock that
 * stepped back mid-run would otherwise leave a time the record refuses.
 */
export const elapsedSeconds = (startedAt: number, nowMs: number): number =>
  Math.max(0, Math.round((nowMs - startedAt) / 1000));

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

  const run = runStartOf(effects, options, preflight);

  // Before the start row, so the estimate reads past runs alone.
  process.stderr.write(
    `gaia audit: ${estimateLine(readPastRuns({effects, mainRoot: options.mainRoot}), run.requested_audit)}\n`
  );

  requireRecordFolder({effects, mainRoot: options.mainRoot});

  // The history feeds the shown costs and the stop of `stop-rule.ts`, never a
  // verdict, so a failed append does not stop the audit.
  try {
    recordRunStart(
      {
        auditFolder: preflight.auditFolder,
        effects,
        mainRoot: options.mainRoot,
        pr: options.pr,
        run,
      },
      preflight.preAuditHead
    );
  } catch (error: unknown) {
    process.stderr.write(
      `gaia audit: the run history was not written: ${String(error)}\n`
    );
  }

  resetCostTotal(effects, options, preflight);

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
    mainRoot: options.mainRoot,
    pr: options.pr,
    root: options.root,
    sessionId: options.sessionId,
  });
  const state: AuditState = {
    ...emptyAuditState(),
    // Before any setup step, so a run that fails in one still publishes as
    // unattended, with the steps a person needs.
    ...autonomyFacts({
      effects,
      machineryRoot: preflight.machineryRoot,
      root: options.root,
    }),
  };
  const session: AuditSession = {
    call: async (spec) => callInSession(session, spec),
    calls,
    effects: {
      ...effects,
      isStopped: () => session.isStopped || session.isInterrupted,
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
    startStep: progress.startStep,
    state,
    temporaryRoot,
    threads: createFindingThreads({
      ...preflight,
      calls,
      mainRoot: options.mainRoot,
      pr: options.pr,
      root: options.root,
      state,
    }),
  };

  const {threads} = session;

  model.mayNameFiles = () => !withholdsNames(session.state);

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
      writeChildFiles(effects, {
        auditFolder: preflight.auditFolder,
        machineryRoot: preflight.machineryRoot,
        mainRoot: options.mainRoot,
        range: `${preflight.base}..${preflight.preAuditHead}`,
        root: options.root,
      })
    );
    await runUntilSignal(session, flow);
  } catch (error: unknown) {
    stop = withLeftCancelled(stopFor(error), session.state);
    appendEvent(effects, preflight.auditFolder, {kind: 'stop', ...stop});

    if (stop.detail !== undefined) {
      process.stderr.write(`gaia audit: driver error: ${stop.detail}\n`);
    }
  } finally {
    // Its refresh timer keeps the process alive, so a throw above must still
    // cancel it. A pending post landing late would also replace the closing
    // progress status that `progress.clear` posts below.
    await progress.stop();
    removeChildSettings(effects, preflight.auditFolder);
  }

  // The file GAIA's mod draws outlives the flow, until the verdict and the
  // thread answers are out.
  return progress.whilePublishing(async () => {
    // A run can park before `settleLeftovers`, where this otherwise runs.
    restoreRepairedWeakTests(session.state);

    // A finished run still owes its verdict, with the rows as they stand.
    try {
      refreshTestRows({
        auditFolder: preflight.auditFolder,
        branch: preflight.branch,
        effects,
        machineryRoot: preflight.machineryRoot,
        preAuditHead: preflight.preAuditHead,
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

    const movedAside = setAsideNote(model);

    if (movedAside !== undefined) session.state.tests.push(movedAside);

    stop = withMovedHead(session, stop);

    const head = auditedHead(session);
    const summary: AuditSummary = {
      ...session.state,
      calls: publicCalls(calls, session.state.findings),
      exemptedFiles: exemptedFiles(
        {base: preflight.base, effects, root: options.root},
        head
      ),
      head,
      isAuthored: authoredLines({
        base: preflight.base,
        effects,
        root: options.root,
        state: session.state,
      }),
      isOnFindings: stop.isOnFindings,
      isReasonShown: stop.isReasonShown,
      isSpecialistRequested: options.isSpecialist,
      isUnfinishedOnly: stop.isUnfinishedOnly,
      isWordingAsked: options.isWordingAsked,
      leftovers: reportedLeftovers(session.state),
      movedHeadNote: stop.movedHeadNote,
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
      unpushedBranch: stop.movedHeadNote && preflight.branch,
      verdict: stop.verdict,
      wallSeconds: elapsedSeconds(startedAt, effects.now().getTime()),
    };
    let {exitCode} = stop;
    let verdict: 'publish-failed' | RecordVerdict = stop.verdict;
    let securityRecord: string | undefined;
    let publishedSummary: AuditSummary | undefined;

    try {
      const published = publishVerdict(
        {
          auditFolder: preflight.auditFolder,
          base: preflight.base,
          driver: options.recordedDriver ?? options.driver,
          effects,
          machineryRoot: preflight.machineryRoot,
          mainRoot: options.mainRoot,
          pr: options.pr,
          root: options.root,
          run,
          settleStatus: progress.settle,
          threads,
        },
        summary
      );

      ({securityRecord, verdict} = published);
      publishedSummary = published;

      if (verdict === 'parked' && exitCode === EXIT.clean) {
        exitCode = EXIT.parked;
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);

      appendEvent(effects, preflight.auditFolder, {
        kind: 'publish-failed',
        message,
      });
      process.stderr.write(`gaia audit: publishing failed: ${message}\n`);
      // The total may be written by now, and this run did not end clean.
      resetCostTotal(effects, options, preflight);
      exitCode = EXIT.driverFailure;
      // The publish may have stopped after the status (a failed `gh pr ready`
      // leaves a clean status on a draft), so the line never claims the verdict
      // was handed off.
      verdict = 'publish-failed';
    }

    // After the verdict is written: these GitHub calls can take minutes, and an
    // interrupt then must not lose it. With the raw effects, since the session's
    // refuse a long step once the flow ended. An interrupted run leaves the
    // threads as they are for the next one.
    if (stop.verdict !== 'interrupted') {
      await finishThreads(threads, effects, publishedSummary);
    }

    await progress.clear();

    const emptyBrief = emptyBriefLine(summary);

    if (emptyBrief !== undefined) {
      process.stderr.write(`gaia audit: ${emptyBrief}\n`);
    }

    const closing = closingLines(
      {effects, mainRoot: options.mainRoot, pr: options.pr, root: options.root},
      session.state,
      {movedAside, securityRecord, summary, verdict}
    );

    for (const line of closing) process.stdout.write(`${line}\n`);

    process.stdout.write(`audit ${verdict} head ${head}\n`);

    return exitCode;
  });
};
