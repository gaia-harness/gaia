/**
 * Runs a model child under a deadline in its own process group, and stops the
 * live ones when the driver itself is stopped. Only a child's own group is
 * ever signalled (`.claude/rules/no-pattern-kill.md`).
 */
import type {DetachedChild, Effects, GroupSignal} from './effects.js';

/** The process groups of the children still running. */
export type ChildRegistry = Set<number>;

export type SuperviseContext = {children: ChildRegistry; effects: Effects};

/** A deadline's exit code, as `timeout(1)` reports one. */
export const DEADLINE_EXIT_CODE = 124;

// A grace long enough for claude to flush its JSON and transcript on TERM,
// short enough that a wedged child stops spending soon after.
const KILL_GRACE_MILLISECONDS = 5000;

/**
 * Runs one child to its exit or its deadline. At the deadline the child's
 * group gets SIGTERM, then SIGKILL after the grace, and the call reports exit
 * 124. Only that group is ever signalled.
 */
export const superviseChild = async (
  context: SuperviseContext,
  spawn: () => DetachedChild,
  deadlineSeconds: number
): Promise<number> => {
  const {children, effects} = context;
  const child = spawn();
  const deadline: {cancelKill?: () => void; hasPassed: boolean} = {
    hasPassed: false,
  };

  children.add(child.pid);

  const cancelDeadline = effects.setTimer(deadlineSeconds * 1000, () => {
    deadline.hasPassed = true;
    effects.killGroup(child.pid, 'SIGTERM');
    deadline.cancelKill = effects.setTimer(KILL_GRACE_MILLISECONDS, () => {
      effects.killGroup(child.pid, 'SIGKILL');
    });
  });

  const exit = await child.exited;

  cancelDeadline();
  deadline.cancelKill?.();
  children.delete(child.pid);

  if (deadline.hasPassed) return DEADLINE_EXIT_CODE;

  return exit.code ?? 1;
};

/** Signals every live child's group; the driver's SIGINT/SIGTERM path. */
export const killLiveChildren = (
  context: SuperviseContext,
  signal: GroupSignal
): void => {
  for (const pid of context.children) context.effects.killGroup(pid, signal);
};
