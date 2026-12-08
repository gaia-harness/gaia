import type {ProcessResult, RunOptions} from '../../util/run-process.js';
import type {
  DetachedChild,
  DetachedSpec,
  Effects,
  GroupSignal,
} from '../effects.js';

/** An in-memory `Effects`: files in a map, timers fired by hand. */
export type FakeEffects = Effects & {
  advance: (ms: number) => void;
  files: Map<string, string>;
  /** Fires the driver's SIGINT/SIGTERM handler. */
  raise: (signal: GroupSignal) => void;
  runs: RunCall[];
  signals: {pid: number; signal: GroupSignal}[];
  spawned: DetachedSpec[];
};

export type RunCall = {
  args: readonly string[];
  command: string;
  options?: RunOptions;
};

/** The command a call runs, with a bounded run's deadline wrapper taken off. */
export const argvOf = (call: RunCall): readonly string[] =>
  call.command === 'bash' && call.args[2] === 'bounded-run' ?
    call.args.slice(4)
  : [call.command, ...call.args];

type RunHandler = (call: RunCall) => ProcessResult | undefined;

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

/**
 * `onRun` answers each `run`; an unanswered one exits 0 with no output.
 * `onSpawn` decides each detached child.
 */
export const fakeEffects = (
  options: {
    onRun?: RunHandler;
    onSpawn?: (spec: DetachedSpec, effects: FakeEffects) => DetachedChild;
    start?: Date;
  } = {}
): FakeEffects => {
  let clock = (options.start ?? new Date('2026-12-06T00:00:00Z')).getTime();
  const timers: {at: number; callback: () => void; live: boolean}[] = [];
  const handlers = new Set<(signal: GroupSignal) => void>();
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
    files: new Map(),
    killGroup: (pid, signal) => {
      effects.signals.push({pid, signal});
    },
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

      return options.onRun?.(call) ?? ok();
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
