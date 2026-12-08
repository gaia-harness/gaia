/**
 * `gaia audit run --pr <n> [--root <abs worktree>] [--base <branch>]
 * [--specialist]`: the pre-merge audit as one command, the default audit
 * unless `--specialist`. Once a flow runs, the last stdout line is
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
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {structuredError} from '../stderr.js';
import {resolveMainWorktreeRoot} from '../util/main-root.js';
import {parseAuditArguments} from './arguments.js';
import {auditFlow} from './audit-flow.js';
import {emptyBriefLine} from './comment-sources.js';
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {realEffects} from './effects.js';
import {runGatePaths} from './gate-paths.js';
import {
  removeChildSettings,
  writeChildIsolation,
  writeReadOnlySettings,
} from './isolation.js';
import type {ModelContext} from './model.js';
import {AuditStop, callModel, deadlineSecondsFor} from './model.js';
import type {AuditOptions, Preflight} from './preflight.js';
import {runPreflight} from './preflight.js';
import {priceCalls, publishVerdict} from './publish.js';
import type {
  AuditState,
  Finding,
  ModelCallRecord,
  RecordVerdict,
  StepCall,
} from './state.js';
import {appendEvent, emptyAuditState} from './state.js';
import {killLiveChildren} from './supervise.js';

/** The audit's order and bound; it returns on clean and throws to stop. */
export type AuditFlow = (session: AuditSession) => Promise<void>;

/** One audit run as its flow sees it, after preflight. */
type AuditSession = {
  /** One supervised model call; its record joins `calls`. */
  call: StepCall;
  calls: ModelCallRecord[];
  /** The driver's effects, with each long step held in `model.children`. */
  effects: Effects;
  /** Set by the driver's signal: no further model call or long step may spawn. */
  isInterrupted: boolean;
  /** Set when the flow has ended: no further model call or long step may spawn. */
  isStopped: boolean;
  model: ModelContext;
  options: AuditOptions;
  /** Calls and long steps started and not yet settled, so a stop can wait them out. */
  pendingCalls: Set<Promise<unknown>>;
  preflight: Preflight;
  state: AuditState;
};

const EXIT = {
  clean: 0,
  driverFailure: 1,
  interrupted: 4,
  parked: 3,
  refused: 2,
} as const;

const USAGE =
  'usage: gaia audit run --pr <n> [--root <abs worktree>] [--base <branch>] [--specialist]\n       gaia audit gate-paths < <changed paths>\n';

/** The offer line a default audit prints before its verdict line. */
export const offerLine = (state: AuditState): string | undefined => {
  const signal = state.specialistAuditSignal;

  if (state.route !== 'default' || signal === undefined) return undefined;

  return signal.isFired ?
      `specialist audit offered: ${signal.reasons.join('; ')}`
    : 'specialist audit not offered';
};

type Stop = {
  exitCode: number;
  reason: string;
  stopping: readonly Finding[];
  verdict: RecordVerdict;
};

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
    exitCode: EXIT.driverFailure,
    reason: `driver error: ${message}`.slice(0, 300),
    stopping: [],
    verdict: 'parked',
  };
};

// Resolves on the flow's own end; rejects with an interrupting AuditStop the
// moment the driver gets SIGINT or SIGTERM. However the flow ends, a call it
// started and never awaited (a sibling of one that failed) may still be
// running: `session.call` and `session.effects.runAsync` stop spawning, every
// live child's group is killed, and the killed calls settle, so each joins
// `calls` before anything publishes. The flow itself is not cancelled.
const runUntilSignal = async (
  session: AuditSession,
  flow: AuditFlow
): Promise<void> => {
  const handler: {remove?: () => void} = {};
  const interrupted = new Promise<never>((_resolve, reject) => {
    handler.remove = session.effects.onSignal((signal) => {
      session.isInterrupted = true;
      killLiveChildren(session.model, 'SIGKILL');
      reject(new AuditStop('interrupted', `the driver received ${signal}`));
    });
  });

  try {
    await Promise.race([flow(session), interrupted]);
  } finally {
    session.isStopped = true;
    handler.remove?.();
    // The signal handler already killed every group, and no call spawns
    // after it.
    if (!session.isInterrupted) killLiveChildren(session.model, 'SIGKILL');
    await Promise.allSettled(session.pendingCalls);
  }
};

const refuseWhenStopped = (session: AuditSession): void => {
  if (session.isInterrupted) {
    throw new AuditStop('interrupted', 'the driver was interrupted');
  }

  if (session.isStopped) {
    throw new Error(
      'a model call or long step started after the audit flow ended'
    );
  }
};

// A killed call or step settles into `pendingCalls` before anything
// publishes, and its result never reaches the flow once the driver stopped.
const tracked = async <T>(
  session: AuditSession,
  start: () => Promise<T>
): Promise<T> => {
  refuseWhenStopped(session);

  const running = start();

  session.pendingCalls.add(running);

  try {
    const result = await running;

    refuseWhenStopped(session);

    return result;
  } finally {
    session.pendingCalls.delete(running);
  }
};

/** Runs the audit after preflight; PR-facing output happens here only. */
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

  const session: AuditSession = {
    call: async (spec) =>
      tracked(session, async () =>
        callModel(model, {
          ...spec,
          deadlineSeconds: deadlineSecondsFor(
            spec.kind,
            preflight.reviewTimeoutSeconds
          ),
        })
      ),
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
    state: emptyAuditState(),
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
  }

  removeChildSettings(effects, preflight.auditFolder);

  const head = effects
    .run('git', ['-C', options.root, 'rev-parse', 'HEAD'])
    .stdout.trim();
  const summary: AuditSummary = {
    ...session.state,
    calls,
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
    stoppingFindings: stop.stopping,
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
        driver: options.driver,
        effects,
        machineryRoot: preflight.machineryRoot,
        mainRoot: options.mainRoot,
        pr: options.pr,
        root: options.root,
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

  const emptyBrief = emptyBriefLine(summary);

  if (emptyBrief !== undefined) {
    process.stderr.write(`gaia audit: ${emptyBrief}\n`);
  }

  const offer = offerLine(session.state);

  if (offer !== undefined) process.stdout.write(`${offer}\n`);

  process.stdout.write(`audit ${verdict} head ${head}\n`);

  return exitCode;
};

// Symlinks resolved, so the comparison and the merge gate's agree.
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

  try {
    mainRoot = resolveMainWorktreeRoot(parsed.value.root);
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
    },
    auditFlow
  );
};
