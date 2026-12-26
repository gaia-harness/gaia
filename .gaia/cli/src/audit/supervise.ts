/**
 * Runs a model child in its own process group under a deadline, and a silence
 * limit when given one, and stops the live ones when the driver itself is
 * stopped. Only a child's own group is
 * ever signalled (`.claude/rules/no-pattern-kill.md`); the groups its commands
 * lead are only waited for.
 */
import {randomUUID} from 'node:crypto';
import type {DetachedChild, Effects, GroupSignal} from './effects.js';
import {GROUP_POLL_MILLISECONDS, MAXIMUM_GROUP_POLLS} from './effects.js';

/** The process groups of the children still running. */
export type ChildRegistry = Set<number>;

export type SuperviseContext = {
  children: ChildRegistry;
  effects: Effects;
  /** Whether the child printed its result; by default, whether it exited 0. */
  hasResult?: () => boolean;
  /** Also stops a child that has written nothing new for a while. */
  silence?: SilenceLimit;
  /** Gets the pid of a child, stopped or ended with no result, that left a process running, or for which that could not be ruled out. */
  survivors?: Set<number>;
};

type SilenceLimit = {
  /** Told that the child was stopped for its silence, before its deadline. */
  onStop: () => void;
  seconds: number;
  /** How much the child has written so far. */
  written: () => number;
};

/** The exit code of a child stopped at its deadline or for its silence, as `timeout(1)` reports a deadline. */
export const DEADLINE_EXIT_CODE = 124;

// A grace long enough for claude to flush its JSON and transcript on TERM,
// short enough that a wedged child stops spending soon after.
const KILL_GRACE_MILLISECONDS = 5000;

const SILENCE_POLL_SECONDS = 15;

const PROCESS_LIST_TIMEOUT_SECONDS = 10;

/**
 * The process groups under `pid`, by parent links: claude starts each command
 * as the leader of a group of its own. Read while `pid` lives, since its
 * children lose the link when it exits. False when the list cannot be read.
 */
const noteDescendantGroups = (
  effects: Effects,
  pid: number,
  groups: Set<number>
): boolean => {
  const listed = effects.run('ps', ['-A', '-o', 'pid=,ppid=,pgid='], {
    timeoutSeconds: PROCESS_LIST_TIMEOUT_SECONDS,
  });

  if (listed.exitCode !== 0) return false;

  const rows = listed.stdout
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
  const found = new Set([pid]);

  // A child can be listed before its parent, so look until nothing is added.
  for (let size = 0; size !== found.size;) {
    size = found.size;

    for (const [child = 0, parent = 0, group = 0] of rows) {
      if (found.has(parent)) {
        found.add(child);
        groups.add(group);
      }
    }
  }

  return true;
};

// Session hooks leave these running past a child. They change no file
// git tracks or lists as untracked (the state reaper also drops stash entries),
// and the run waits for them at its end.
const HOOK_SCRIPT = /\/(?:usage-flush|state-reaper|notebook\/reconcile)\.sh /;

/**
 * The process groups holding `marker`, which a process keeps when its parent
 * exits and `ps` no longer links it to the child. `e` appends each command's
 * environment, on macOS and Linux alike. macOS hides it for its own binaries,
 * such as `/bin/sh`, so only what else they started is found. False when the
 * list cannot be read.
 */
const noteMarkedGroups = (
  effects: Effects,
  marker: string,
  groups: Set<number>
): boolean => {
  const listed = effects.run('ps', ['axeww', '-o', 'pgid=,command='], {
    timeoutSeconds: PROCESS_LIST_TIMEOUT_SECONDS,
  });

  if (listed.exitCode !== 0) return false;

  const marked = listed.stdout
    .split('\n')
    .map((line) => `${line.trim()} `)
    .filter((line) => line.includes(` ${marker} `));
  const hooks = new Set(
    marked
      .filter((line) => HOOK_SCRIPT.test(line))
      .map((line) => Number.parseInt(line, 10))
  );

  for (const line of marked) {
    const group = Number.parseInt(line, 10);

    if (!hooks.has(group)) groups.add(group);
  }

  return true;
};

/** Waits for every one of `groups` to end; false when one is still there at the bound. */
const groupsGone = async (
  effects: Effects,
  groups: ReadonlySet<number>
): Promise<boolean> => {
  const isAnyAlive = (): boolean =>
    [...groups].some((group) => effects.isGroupAlive(group));

  for (let poll = 0; poll < MAXIMUM_GROUP_POLLS && isAnyAlive(); poll += 1) {
    // eslint-disable-next-line no-await-in-loop -- each look waits out the interval after the one before it
    await new Promise<void>((resolve) => {
      effects.setTimer(GROUP_POLL_MILLISECONDS, resolve);
    });
  }

  return !isAnyAlive();
};

/**
 * Calls `look` at each poll, and `stop` once `silence.seconds` passed with
 * nothing new written. Counts its own polls, never the clock: a machine that
 * slept was not a silent child.
 */
const watchSilence = (
  effects: Effects,
  silence: SilenceLimit,
  {look, stop}: {look: () => void; stop: () => void}
): (() => void) => {
  const watch: {cancel?: () => void; silentPolls: number; written: number} = {
    silentPolls: 0,
    written: 0,
  };

  const watchOn = (): void => {
    watch.cancel = effects.setTimer(SILENCE_POLL_SECONDS * 1000, () => {
      const written = silence.written();

      look();
      watch.silentPolls = written === watch.written ? watch.silentPolls + 1 : 0;
      watch.written = written;

      if (watch.silentPolls * SILENCE_POLL_SECONDS >= silence.seconds) stop();
      else watchOn();
    });
  };

  watchOn();

  return () => watch.cancel?.();
};

/**
 * Runs one child to its exit, its deadline or the end of the silence allowed
 * it. At either limit the child's group gets SIGTERM, then SIGKILL after the
 * grace, and the call reports exit 124. `spawn` puts `callEnvironment` in the
 * child's environment, so what the child started is found after the parent
 * links are cut.
 */
export const superviseChild = async (
  context: SuperviseContext,
  spawn: (callEnvironment: {GAIA_AUDIT_CALL: string}) => DetachedChild,
  deadlineSeconds: number
): Promise<number> => {
  const {children, effects, silence, survivors} = context;
  const callId = randomUUID();
  const child = spawn({GAIA_AUDIT_CALL: callId});
  const stop: {cancelKill?: () => void; isStopped: boolean} = {
    isStopped: false,
  };

  children.add(child.pid);

  const groups = new Set([child.pid]);
  const listing = {isComplete: true};

  // While the child lives: its exit cuts the parent links to what it started.
  const look = (): void => {
    listing.isComplete =
      noteDescendantGroups(effects, child.pid, groups) && listing.isComplete;
  };

  const signal = (name: GroupSignal): void => {
    // Before the signal, which can end the child.
    look();
    effects.killGroup(child.pid, name);
  };

  const stopChild = (): void => {
    if (stop.isStopped) return;

    stop.isStopped = true;
    signal('SIGTERM');
    stop.cancelKill = effects.setTimer(KILL_GRACE_MILLISECONDS, () => {
      signal('SIGKILL');
    });
  };

  const cancelDeadline = effects.setTimer(deadlineSeconds * 1000, stopChild);
  const cancelSilence =
    silence &&
    watchSilence(effects, silence, {
      look,
      stop: () => {
        if (!stop.isStopped) silence.onStop();

        stopChild();
      },
    });

  const exit = await child.exited;

  cancelDeadline();
  cancelSilence?.();

  // A command the child had running can outlive it and go on writing to the
  // tree, which the caller is about to put back.
  const isCutShort =
    stop.isStopped || !(context.hasResult?.() ?? exit.code === 0);

  if (isCutShort) {
    listing.isComplete =
      noteMarkedGroups(effects, `GAIA_AUDIT_CALL=${callId}`, groups) &&
      listing.isComplete;

    if (!(await groupsGone(effects, groups)) || !listing.isComplete) {
      survivors?.add(child.pid);
    }
  }

  stop.cancelKill?.();
  children.delete(child.pid);

  if (stop.isStopped) return DEADLINE_EXIT_CODE;

  return exit.code ?? 1;
};

/** Signals every live child's group; the driver's SIGINT/SIGTERM path. */
export const killLiveChildren = (
  context: SuperviseContext,
  signal: GroupSignal
): void => {
  for (const pid of context.children) context.effects.killGroup(pid, signal);
};
