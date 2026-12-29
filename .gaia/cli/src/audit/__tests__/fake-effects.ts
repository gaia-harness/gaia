import type {ProcessResult} from '../../util/run-process.js';
import type {
  AsyncRunOptions,
  DetachedChild,
  DetachedSpec,
  Effects,
  GroupSignal,
} from '../effects.js';
import type {ModelContext} from '../model.js';

/** An in-memory `Effects`: files in a map, timers fired by hand. */
export type FakeEffects = Effects & {
  advance: (ms: number) => void;
  files: Map<string, string>;
  /** The pids of the long steps still running, in start order. */
  liveRuns: number[];
  /** Fires the driver's SIGINT/SIGTERM handler. */
  raise: (signal: GroupSignal) => void;
  runs: RunCall[];
  signals: {pid: number; signal: GroupSignal}[];
  spawned: DetachedSpec[];
};

export type RunCall = {
  args: readonly string[];
  command: string;
  /** Set on a long step, run through `runAsync`. */
  isAsync?: true;
  options?: AsyncRunOptions;
};

/** The command a call runs, with a bounded run's deadline wrapper taken off. */
export const argvOf = (call: RunCall): readonly string[] =>
  call.command === 'bash' && call.args[2] === 'bounded-run' ?
    call.args.slice(4)
  : [call.command, ...call.args];

/** `pending`: the long step runs until its group is signalled. */
export type RunAsyncHandler = (
  call: RunCall
) => 'pending' | ProcessResult | undefined;

type RunHandler = (call: RunCall) => ProcessResult | undefined;

/** Whether a call posts a review on the pull request. */
export const isReviewPost = (call: RunCall): boolean => {
  const argv = argvOf(call);

  return (
    argv.includes('POST') &&
    argv.some((argument) => /\/pulls\/\d+\/reviews$/.test(argument))
  );
};

// Clear of the detached children's fake pids.
const FIRST_RUN_PID = 9000;

export const ok = (stdout = ''): ProcessResult => ({
  exitCode: 0,
  stderr: '',
  stdout,
});

export const fail = (stderr = 'failed', exitCode = 1): ProcessResult => ({
  exitCode,
  stderr,
  stdout: '',
});

// `bash -c <script> <name> <library> <machinery> <tree>`, then the paths.
const PROTECTION_PATHS_START = 6;

/** The protected-path read's answer for each path its arguments name. */
export const protectionAnswer = (
  args: readonly string[],
  protectedPaths: readonly string[]
): ProcessResult =>
  ok(
    args
      .slice(PROTECTION_PATHS_START)
      .map(
        (file) =>
          `${protectedPaths.includes(file) ? 'protected' : 'not-protected'} ${file}\0`
      )
      .join('')
  );

/**
 * `onRun` answers each `run`, and each `runAsync` `onRunAsync` leaves
 * unanswered; an unanswered one exits 0 with no output, except that `mktemp`
 * prints its template and a review's post its id. `onSpawn` decides each
 * detached child.
 */
export const fakeEffects = (
  options: {
    onRun?: RunHandler;
    onRunAsync?: RunAsyncHandler;
    onSpawn?: (spec: DetachedSpec, effects: FakeEffects) => DetachedChild;
    start?: Date;
  } = {}
): FakeEffects => {
  let clock = (options.start ?? new Date('2026-12-06T00:00:00Z')).getTime();
  const timers: {at: number; callback: () => void; live: boolean}[] = [];
  const handlers = new Set<(signal: GroupSignal) => void>();
  const pendingRuns = new Map<number, (result: ProcessResult) => void>();
  let nextRunPid = FIRST_RUN_PID;
  const effects: FakeEffects = {
    advance: (ms) => {
      clock += ms;

      for (const timer of timers.toSorted((a, b) => a.at - b.at)) {
        if (timer.live && timer.at <= clock) {
          timer.live = false;
          timer.callback();
        }
      }
    },
    appendFile: (filePath, text) => {
      effects.files.set(filePath, (effects.files.get(filePath) ?? '') + text);
    },
    exclusively: (_lockFile, section) => section(),
    files: new Map(),
    isGroupAlive: () => false,
    killGroup: (pid, signal) => {
      effects.signals.push({pid, signal});
      pendingRuns.get(pid)?.(fail(`killed by ${signal}`));
      pendingRuns.delete(pid);
    },
    liveRuns: [],
    mkdir: () => {},
    now: () => new Date(clock),
    onSignal: (handler) => {
      handlers.add(handler);

      return () => {
        handlers.delete(handler);
      };
    },
    raise: (signal) => {
      for (const handler of handlers) handler(signal);
    },
    readFile: (filePath) => effects.files.get(filePath),
    run: (command, args, runOptions) => {
      const call = {args, command, options: runOptions};

      effects.runs.push(call);

      return (
        options.onRun?.(call) ??
        (isReviewPost(call) ?
          ok('{"id":1,"node_id":"R1"}')
        : ok(command === 'mktemp' ? `${args.at(-1) ?? ''}\n` : ''))
      );
    },
    runAsync: async (command, args, runOptions) => {
      const call: RunCall = {args, command, isAsync: true, options: runOptions};
      const pid = nextRunPid;

      nextRunPid += 1;
      effects.runs.push(call);
      runOptions?.children?.add(pid);
      effects.liveRuns.push(pid);

      try {
        const answer = options.onRunAsync?.(call);

        if (answer === 'pending') {
          return await new Promise<ProcessResult>((resolve) => {
            pendingRuns.set(pid, resolve);
          });
        }

        return answer ?? options.onRun?.(call) ?? ok();
      } finally {
        runOptions?.children?.delete(pid);
        effects.liveRuns = effects.liveRuns.filter((live) => live !== pid);
      }
    },
    runs: [],
    setTimer: (ms, callback) => {
      const timer = {at: clock + ms, callback, live: true};

      timers.push(timer);

      return () => {
        timer.live = false;
      };
    },
    signals: [],
    spawnDetached: (spec) => {
      effects.spawned.push(spec);

      return (
        options.onSpawn?.(spec, effects) ?? {
          exited: Promise.resolve({code: 0, signal: null}),
          pid: 4242,
        }
      );
    },
    spawned: [],
    writeFile: (filePath, text) => {
      effects.files.set(filePath, text);
    },
  };

  return effects;
};

/** A child that exits only when `finish` is called. */
export const pendingChild = (
  pid: number
): DetachedChild & {finish: (code: null | number) => void} => {
  const exit: {resolve?: (code: null | number) => void} = {};
  const exited = new Promise<{code: null | number; signal: null | string}>(
    (resolve) => {
      exit.resolve = (code) => {
        resolve({code, signal: null});
      };
    }
  );

  return {
    exited,
    finish: (code) => {
      exit.resolve?.(code);
    },
    pid,
  };
};

/** Lets every promise already settled run its followers, timers' own included. */
export const flushMacrotask = async (): Promise<void> => {
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
};

/** What `callModel` needs, over a tree at `/tree`. */
export const modelContext = (
  effects: FakeEffects,
  auditFolder = '/audit'
): ModelContext => ({
  auditFolder,
  children: new Set(),
  effects,
  machineryRoot: '/machinery',
  readOnlySettingsFile: '/settings.json',
  root: '/tree',
  writeSettingsFile: '/write-settings.json',
});
