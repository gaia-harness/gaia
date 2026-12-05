/**
 * `gaia audit run --pr <n> [--root <abs worktree>] [--base <branch>]`: the
 * pre-merge audit as one command. Once a flow runs, the last stdout line is
 * `audit <verdict> head <sha>`.
 *
 * Exit: 0 clean, 3 parked, 4 interrupted, 2 usage, a refused preflight or no
 * flow built, 1 driver or publish failure. A driver failure is still
 * published, as a park whose reason starts `driver error:`; only a failed
 * publish leaves the PR without a verdict.
 */
import path from 'node:path';
import {structuredError} from '../stderr.js';
import {resolveMainWorktreeRoot} from '../util/main-root.js';
import {parseValueFlags} from '../util/parse-value-flags.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import type {BriefSources} from './brief.js';
import type {AuditSummary} from './comment.js';
import type {Effects} from './effects.js';
import {realEffects} from './effects.js';
import type {CallResult, CallSpec, ModelContext} from './model.js';
import {
  AuditStop,
  callModel,
  deadlineSecondsFor,
  writeReadOnlySettings,
} from './model.js';
import type {AuditOptions, Preflight} from './preflight.js';
import {runPreflight} from './preflight.js';
import {priceCalls, publishVerdict} from './publish.js';
import type {
  Finding,
  Leftover,
  ModelCallRecord,
  RecordRoute,
  RecordVerdict,
  Requirement,
} from './state.js';
import {appendEvent} from './state.js';
import {killLiveChildren} from './supervise.js';

/** The audit's order and bound; it returns on clean and throws to stop. */
export type AuditFlow = (session: AuditSession) => Promise<void>;

type AuditSession = {
  /** One supervised model call; its record joins `calls`. */
  call: (spec: Omit<CallSpec, 'deadlineSeconds'>) => Promise<CallResult>;
  calls: ModelCallRecord[];
  effects: Effects;
  /** Set by the driver's signal: no further model call may spawn. */
  isInterrupted: boolean;
  model: ModelContext;
  options: AuditOptions;
  /** Calls started and not yet settled, so an interrupt can wait them out. */
  pendingCalls: Set<Promise<unknown>>;
  preflight: Preflight;
  state: AuditState;
};

/** What a flow records as it goes; a park or an error keeps what it had. */
type AuditState = {
  ciPreexisting: string[];
  findings: Finding[];
  leftovers: Leftover[];
  oracles: string;
  requirementQuestions: string[];
  requirements: Requirement[];
  route: RecordRoute;
  routeReason: string;
  rulings: string[];
  sources: BriefSources | undefined;
  tests: string[];
};

const EXIT = {
  clean: 0,
  driverFailure: 1,
  interrupted: 4,
  parked: 3,
  refused: 2,
} as const;

const USAGE =
  'usage: gaia audit run --pr <n> [--root <abs worktree>] [--base <branch>]\n';

const emptyState = (): AuditState => ({
  ciPreexisting: [],
  findings: [],
  leftovers: [],
  oracles: '',
  requirementQuestions: [],
  requirements: [],
  route: 'none',
  routeReason: 'not routed',
  rulings: [],
  sources: undefined,
  tests: [],
});

type Stop = {exitCode: number; reason: string; verdict: RecordVerdict};

const stopFor = (error: unknown): Stop => {
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof AuditStop) {
    return {
      exitCode: EXIT[error.verdict],
      reason: message,
      verdict: error.verdict,
    };
  }

  return {
    exitCode: EXIT.driverFailure,
    reason: `driver error: ${message}`.slice(0, 300),
    verdict: 'parked',
  };
};

// Resolves on the flow's own end; rejects with an interrupting AuditStop the
// moment the driver gets SIGINT or SIGTERM, after killing every live child's
// group and letting the killed calls settle, so each joins `calls`. The flow
// is not cancelled, but `session.call` refuses to spawn once interrupted.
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
  } catch (error: unknown) {
    if (session.isInterrupted) {
      await Promise.allSettled(session.pendingCalls);
    }

    throw error;
  } finally {
    handler.remove?.();
  }
};

const refuseWhenInterrupted = (session: AuditSession): void => {
  if (session.isInterrupted) {
    throw new AuditStop('interrupted', 'the driver was interrupted');
  }
};

/** Runs the audit after preflight; PR-facing output happens here only. */
export const runAudit = async (
  effects: Effects,
  options: AuditOptions,
  flow: AuditFlow | undefined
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

  if (flow === undefined) {
    process.stderr.write('gaia audit: audit flow not built yet\n');

    return EXIT.refused;
  }

  const calls: ModelCallRecord[] = [];
  const model: ModelContext = {
    auditFolder: preflight.auditFolder,
    children: new Set(),
    effects,
    onRecord: (record) => {
      calls.push(record);
    },
    readOnlySettingsFile: '',
    root: options.root,
  };

  const session: AuditSession = {
    call: async (spec) => {
      refuseWhenInterrupted(session);

      const running = callModel(model, {
        ...spec,
        deadlineSeconds: deadlineSecondsFor(
          spec.kind,
          preflight.reviewTimeoutSeconds
        ),
      });

      session.pendingCalls.add(running);

      try {
        const result = await running;

        refuseWhenInterrupted(session);

        return result;
      } finally {
        session.pendingCalls.delete(running);
      }
    },
    calls,
    effects,
    isInterrupted: false,
    model,
    options,
    pendingCalls: new Set(),
    preflight,
    state: emptyState(),
  };
  let stop: Stop = {exitCode: EXIT.clean, reason: '', verdict: 'clean'};

  try {
    model.readOnlySettingsFile = writeReadOnlySettings(
      effects,
      options.root,
      preflight.auditFolder
    );
    await runUntilSignal(session, flow);
  } catch (error: unknown) {
    stop = stopFor(error);
    appendEvent(effects, preflight.auditFolder, {kind: 'stop', ...stop});
  }

  const head = effects
    .run('git', ['-C', options.root, 'rev-parse', 'HEAD'])
    .stdout.trim();
  const summary: AuditSummary = {
    ...session.state,
    callCostsUsd: priceCalls(
      {effects, mainRoot: options.mainRoot, root: options.root},
      calls,
      effects.now().toISOString().slice(0, 10)
    ),
    calls,
    head,
    reason: stop.reason,
    verdict: stop.verdict,
    wallSeconds: Math.round((effects.now().getTime() - startedAt) / 1000),
  };
  let {exitCode} = stop;
  let {verdict} = stop;

  try {
    verdict = publishVerdict(
      {
        auditFolder: preflight.auditFolder,
        base: preflight.base,
        effects,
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
  }

  process.stdout.write(`audit ${verdict} head ${head}\n`);

  return exitCode;
};

const FLAGS = {'--base': 'base', '--pr': 'pr', '--root': 'root'} as const;

/** Parses `run --pr <n> [--root <dir>] [--base <branch>]`. */
export const parseAuditArguments = (
  argv: readonly string[],
  currentDirectory: string
):
  | {message: string; ok: false}
  | {ok: true; value: {baseBranch?: string; pr: number; root: string}} => {
  if (argv[0] !== 'run') return {message: 'expected `run`', ok: false};

  const parsed = parseValueFlags(argv.slice(1), FLAGS);

  if (!parsed.ok) return parsed;
  if (parsed.state.json) return {message: 'unknown flag: --json', ok: false};

  const {base, pr, root} = parsed.state.collected;

  if (pr === undefined || !/^[1-9]\d{0,9}$/.test(pr)) {
    return {message: '--pr needs a PR number', ok: false};
  }

  if (root !== undefined && !path.isAbsolute(root)) {
    return {message: '--root needs an absolute path', ok: false};
  }

  return {
    ok: true,
    value: {
      ...(base === undefined ? {} : {baseBranch: base}),
      pr: Number(pr),
      root: root ?? resolveRepoRoot(currentDirectory),
    },
  };
};

/** The `audit` subcommand. */
export const run = async (args: string[]): Promise<number> => {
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

  return runAudit(realEffects, {...parsed.value, mainRoot}, undefined);
};
