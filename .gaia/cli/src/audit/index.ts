/**
 * `gaia audit run --pr <n> [--root <abs worktree>] [--base <branch>]
 * [--specialist] [--progress] [--keep-temp]`: the pre-merge audit as one command, the
 * default audit unless `--specialist`; `--progress` prints each stage to
 * stderr; `--keep-temp` keeps the run's temp root. Once a flow runs, the last stdout line is
 * `audit <verdict> head <sha>`; after a default audit the line before it is
 * `specialist audit offered: <reasons>` or `specialist audit not offered`.
 *
 * Exit: 0 clean, 3 parked, 4 interrupted, 2 usage or a refused preflight, 1
 * driver or publish failure. A driver failure is still
 * published, as a park whose reason starts `driver error:`. A failed publish
 * prints `audit publish-failed head <sha>`: the PR may carry no verdict, or a
 * clean status on a PR `gh pr ready` failed to take out of draft.
 */
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {structuredError} from '../stderr.js';
import {resolveMainWorktreeRoot} from '../util/main-root.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {parseAuditArguments} from './arguments.js';
import {auditFlow} from './audit-flow.js';
import {emptyBriefLine} from './comment-sources.js';
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {realEffects, withTemporaryRoot} from './effects.js';
import {runGatePaths} from './gate-paths.js';
import {
  removeChildSettings,
  writeChildIsolation,
  writeReadOnlySettings,
} from './isolation.js';
import {acceptableStopping} from './leftover-settle.js';
import type {ModelContext} from './model.js';
import {AuditStop, callModel, deadlineSecondsFor} from './model.js';
import type {AuditOptions, Preflight} from './preflight.js';
import {runPreflight} from './preflight.js';
import {priceCalls} from './price-calls.js';
import {createProgress, stageOf} from './progress.js';
import {publishVerdict} from './publish.js';
import {publicRunText} from './run-security.js';
import type {AuditFlow, AuditSession} from './session.js';
import {runUntilSignal, tracked} from './session.js';
import type {
  AuditState,
  Finding,
  ModelCallRecord,
  RecordVerdict,
} from './state.js';
import {appendEvent, emptyAuditState} from './state.js';
import {mktempDirectory} from './step-helpers.js';

export type {AuditFlow} from './session.js';

const EXIT = {
  clean: 0,
  driverFailure: 1,
  interrupted: 4,
  parked: 3,
  refused: 2,
} as const;

const USAGE =
  'usage: gaia audit run --pr <n> [--root <abs worktree>] [--base <branch>] [--specialist] [--progress] [--keep-temp]\n       gaia audit gate-paths < <changed paths>\n';

/** The offer line a default audit prints before its verdict line. */
export const offerLine = (state: AuditState): string | undefined => {
  const signal = state.specialistAuditSignal;

  if (state.route !== 'default' || signal === undefined) return undefined;

  return signal.isFired ?
      `specialist audit offered: ${signal.reasons.join('; ')}`
    : 'specialist audit not offered';
};

type Stop = {
  /** A driver error's raw message: for the local event and stderr only. */
  detail?: string;
  exitCode: number;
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
      reason: message,
      stopping: error.stopping,
      verdict: error.verdict,
    };
  }

  return {
    detail: message.slice(0, 1000),
    exitCode: EXIT.driverFailure,
    reason: DRIVER_ERROR_REASON,
    stopping: [],
    verdict: 'parked',
  };
};

/** The run inside its temp root: `effects` start every process with the root as `TMPDIR`. */
const auditInRoot = async (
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
    state: emptyAuditState(),
    temporaryRoot,
  };
  let stop: Stop = {
    exitCode: EXIT.clean,
    reason: '',
    stopping: [],
    verdict: 'clean',
  };

  try {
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

  const head = effects
    .run('git', ['-C', options.root, 'rev-parse', 'HEAD'])
    .stdout.trim();
  const publicText = publicRunText(
    session.state.rulings,
    calls,
    session.state.findings
  );
  const summary: AuditSummary = {
    ...session.state,
    calls: publicText.calls,
    head,
    isSpecialistRequested: options.isSpecialist,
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
    rulings: publicText.rulings,
    stoppingFindings: acceptableStopping(
      stop.stopping,
      session.state.findings,
      session.state.everyAccept
    ),
    verdict: stop.verdict,
    wallSeconds: Math.round((effects.now().getTime() - startedAt) / 1000),
  };
  let {exitCode} = stop;
  let verdict: 'publish-failed' | RecordVerdict = stop.verdict;

  try {
    verdict = publishVerdict(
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
    ).verdict;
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

  const offer = offerLine(session.state);

  if (offer !== undefined) process.stdout.write(`${offer}\n`);

  process.stdout.write(`audit ${verdict} head ${head}\n`);

  return exitCode;
};

const BACKGROUND_POLL_MILLISECONDS = 100;

// A minute: room for a flush of a long transcript, while a wedged script cannot
// hold the run open for good.
const MAXIMUM_BACKGROUND_POLLS = 600;

/**
 * Waits for the scripts a model child's hooks leave running with the temp root
 * as `TMPDIR`. Found by command line: each hook leads a process group of its
 * own, so the child's group never holds them. The flusher runs from the
 * machinery copy; the reaper and reconcile run from the main checkout.
 */
const waitForHookScripts = async (
  effects: Effects,
  {machineryRoot, mainRoot}: {machineryRoot: string; mainRoot: string}
): Promise<void> => {
  const fromMain = [
    '.gaia/scripts/state-reaper.sh',
    '.gaia/scripts/notebook/reconcile.sh',
  ].map((script) => path.join(mainRoot, script));
  const isHookScript = (line: string): boolean =>
    (line.includes(`${machineryRoot}/`) &&
      line.includes('/.gaia/scripts/usage-flush.sh')) ||
    fromMain.some((script) => line.includes(script));

  for (let poll = 0; poll < MAXIMUM_BACKGROUND_POLLS; poll += 1) {
    // `-ww` keeps a long command line whole.
    const listed = effects.run('ps', ['-A', '-ww', '-o', 'args=']);

    if (!listed.stdout.split('\n').some(isHookScript)) return;

    // eslint-disable-next-line no-await-in-loop -- each poll follows the last
    await new Promise<void>((resolve) => {
      effects.setTimer(BACKGROUND_POLL_MILLISECONDS, resolve);
    });
  }
};

/** Runs preflight, then the audit in its own temp root; PR-facing output happens only under this call. */
export const runAudit = async (
  effects: Effects,
  options: AuditOptions,
  flow: AuditFlow
): Promise<number> => {
  const checked = runPreflight(effects, options);

  if (!checked.ok) {
    process.stderr.write(`gaia audit: refused: ${checked.message}\n`);

    return EXIT.refused;
  }

  const preflight = checked.value;
  // With no listener, SIGINT or SIGTERM exits Node without running the
  // `finally` below. The flow's own listener covers only the flow; this no-op
  // one swallows a signal outside it, from here until `runAudit` returns.
  const releaseSignals = effects.onSignal(() => {});
  // The run's own temp root, outside `.gaia/local`, which some scripts refuse;
  // every process the run starts between making and removing it gets it as
  // `TMPDIR`.
  const temporaryRoot = mktempDirectory(
    effects,
    path.join(tmpdir(), 'gaia-audit.XXXXXXXX')
  );

  if (temporaryRoot === undefined) {
    process.stderr.write('gaia audit: refused: could not make a temp root\n');
    releaseSignals();

    return EXIT.refused;
  }

  const rooted = withTemporaryRoot(effects, temporaryRoot);

  try {
    return await auditInRoot(rooted, {
      flow,
      options,
      preflight,
      temporaryRoot,
    });
  } finally {
    // Every child has settled by now, but its hooks' background scripts may
    // still be using the root.
    if (!options.isKeepTemp) {
      await waitForHookScripts(rooted, {
        machineryRoot: preflight.machineryRoot,
        mainRoot: options.mainRoot,
      });
    }

    if (options.isKeepTemp) {
      process.stderr.write(`gaia audit: kept temp root ${temporaryRoot}\n`);
    } else if (effects.run('rm', ['-rf', temporaryRoot]).exitCode !== 0) {
      process.stderr.write(
        `gaia audit: could not remove temp root ${temporaryRoot}\n`
      );
    }

    releaseSignals();
  }
};

// Symlinks resolved, so one file reached by two paths compares equal.
const realPathOrEmpty = (file: string): string => {
  try {
    return realpathSync(file);
  } catch {
    return '';
  }
};

/** The `audit` subcommand. */
export const run = async (args: string[]): Promise<number> => {
  if (args[0] === 'gate-paths') return runGatePaths(args.slice(1));

  const parsed = parseAuditArguments(args, process.cwd());

  if (!parsed.ok) {
    structuredError({code: 'invalid_arguments', message: parsed.message});
    process.stderr.write(USAGE);

    return EXIT.refused;
  }

  let mainRoot: string;
  let root: string;

  try {
    // Resolve `--root` to its checkout's top level: `--root "$PWD"` typed
    // from a subdirectory names that directory, and later steps join
    // repo-relative paths to the root or strip it as a prefix.
    root = resolveRepoRoot(parsed.value.root);
    mainRoot = resolveMainWorktreeRoot(root);
  } catch (error: unknown) {
    process.stderr.write(
      `gaia audit: refused: no main checkout resolves from ${parsed.value.root}: ${error instanceof Error ? error.message : String(error)}\n`
    );

    return EXIT.refused;
  }

  return runAudit(
    realEffects,
    {
      ...parsed.value,
      driver: realPathOrEmpty(fileURLToPath(import.meta.url)),
      mainDriver: realPathOrEmpty(path.join(mainRoot, '.gaia/cli/gaia')),
      mainRoot,
      recordedDriver: path.join(
        realPathOrEmpty(path.join(mainRoot, '.gaia/cli')),
        'gaia'
      ),
      root,
    },
    auditFlow
  );
};
