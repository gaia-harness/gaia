/**
 * Runs a model child in its own process group under a deadline, and a silence
 * limit when given one, and stops the live ones when the driver itself is
 * stopped. Only a child's own group is
 * ever signalled (`.claude/rules/no-pattern-kill.md`).
 */
import type {DetachedChild, Effects, GroupSignal} from './effects.js';
import {GROUP_POLL_MILLISECONDS, MAXIMUM_GROUP_POLLS} from './effects.js';

/** The process groups of the children still running. */
export type ChildRegistry = Set<number>;

export type SuperviseContext = {
  children: ChildRegistry;
  effects: Effects;
  /** Also stops a child that has written nothing new for a while. */
  silence?: SilenceLimit;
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

const groupGone = async (effects: Effects, pid: number): Promise<void> => {
  for (
    let poll = 0;
    poll < MAXIMUM_GROUP_POLLS && effects.isGroupAlive(pid);
    poll += 1
  ) {
    // eslint-disable-next-line no-await-in-loop -- each look waits out the interval after the one before it
    await new Promise<void>((resolve) => {
      effects.setTimer(GROUP_POLL_MILLISECONDS, resolve);
    });
  }
};

/**
 * Calls `stop` once `silence.seconds` passed with nothing new written. Counts
 * its own polls, never the clock: a machine that slept was not a silent child.
 */
const watchSilence = (
  effects: Effects,
  silence: SilenceLimit,
  stop: () => void
): (() => void) => {
  const watch: {cancel?: () => void; silentPolls: number; written: number} = {
    silentPolls: 0,
    written: 0,
  };

  const watchOn = (): void => {
    watch.cancel = effects.setTimer(SILENCE_POLL_SECONDS * 1000, () => {
      const written = silence.written();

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
 * grace, and the call reports exit 124.
 */
export const superviseChild = async (
  context: SuperviseContext,
  spawn: () => DetachedChild,
  deadlineSeconds: number
): Promise<number> => {
  const {children, effects, silence} = context;
  const child = spawn();
  const stop: {cancelKill?: () => void; isStopped: boolean} = {
    isStopped: false,
  };

  children.add(child.pid);

  const stopChild = (): void => {
    if (stop.isStopped) return;

    stop.isStopped = true;
    effects.killGroup(child.pid, 'SIGTERM');
    stop.cancelKill = effects.setTimer(KILL_GRACE_MILLISECONDS, () => {
      effects.killGroup(child.pid, 'SIGKILL');
    });
  };

  const cancelDeadline = effects.setTimer(deadlineSeconds * 1000, stopChild);
  const cancelSilence =
    silence &&
    watchSilence(effects, silence, () => {
      if (!stop.isStopped) silence.onStop();

      stopChild();
    });

  const exit = await child.exited;

  cancelDeadline();
  cancelSilence?.();

  // A command the child had running can outlive it and go on writing to the
  // tree, which the caller is about to put back.
  if (stop.isStopped) await groupGone(effects, child.pid);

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
