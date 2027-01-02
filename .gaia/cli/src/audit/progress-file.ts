/**
 * The file GAIA's mod draws a running audit from. It informs a person and
 * nothing else reads it, so a write that fails changes nothing in the audit.
 * The mod that reads it: `.claude/skills/gaia-mod/hooks/audit-progress.js`.
 */
import path from 'node:path';
import type {Effects} from './effects.js';
import type {FlowContext} from './state.js';
import {timeStage} from './state.js';

// The mod takes a file that goes unrenewed for a few of these for a dead audit's.
const RENEW_MILLISECONDS = 60_000;

const SESSION_ID = /^[\w-]{1,64}$/u;

export type ProgressFile = {
  /** Removes the file; no later step writes it again. */
  remove: () => void;
  /** Notes that a step begins now; the returned function notes its end. */
  startStep: (name: string) => () => void;
};

/** Times are milliseconds since the epoch; a step without an end still runs. */
type Step = {endedAt?: number; name: string; startedAt: number};

const noop = (): void => {};

const noFile: ProgressFile = {remove: noop, startStep: () => noop};

/**
 * One file per pull request and Claude Code session. An audit no session
 * started has nobody to show it to, and writes none.
 */
export const createProgressFile = ({
  effects,
  mainRoot,
  pr,
  sessionId = '',
}: {
  effects: Effects;
  mainRoot: string;
  pr: number;
  sessionId?: string;
}): ProgressFile => {
  if (!SESSION_ID.test(sessionId)) return noFile;

  const folder = path.join(mainRoot, '.gaia/local/cache/shared/audit-progress');
  const file = path.join(folder, `${sessionId}.${pr}.json`);
  const now = (): number => effects.now().getTime();
  const startedAt = now();
  const steps: Step[] = [];
  // Calls of one kind that run together are one step, from the first one's
  // start to the last one's end.
  const running = new Map<string, {calls: number; step: Step}>();
  let isRemoved = false;
  let cancelRenewal: (() => void) | undefined;

  const write = (): void => {
    if (isRemoved) return;

    cancelRenewal?.();
    cancelRenewal = effects.setTimer(RENEW_MILLISECONDS, write);

    try {
      effects.mkdir(folder);
      effects.writeFile(
        file,
        JSON.stringify({pr, renewedAt: now(), startedAt, steps})
      );
    } catch {
      // The next step or renewal tries again.
    }
  };

  // Nothing is written before the first step: the renewal timer keeps the process
  // up, and only `remove`, at the end of the run, cancels it.
  return {
    remove: () => {
      isRemoved = true;
      cancelRenewal?.();

      try {
        effects.run('rm', ['-f', file]);
      } catch {
        // The mod stops showing a file that is no longer renewed.
      }
    },
    startStep: (label) => {
      // `Security tests 1` and `Security tests 2` are two rounds of one kind.
      const name = label.replace(/ \d+$/u, '');
      const group = running.get(name) ?? {
        calls: 0,
        step: {name, startedAt: now()},
      };

      if (group.calls === 0) {
        running.set(name, group);
        steps.push(group.step);
      }

      group.calls += 1;
      write();

      return () => {
        group.calls -= 1;

        if (group.calls > 0) return;

        running.delete(name);
        group.step.endedAt = now();
        write();
      };
    },
  };
};

/** `timeStage` for a stage that GAIA's mod shows as a step. */
export const timeStep = async <T>(
  context: Pick<FlowContext, 'auditFolder' | 'effects' | 'startStep' | 'state'>,
  name: string,
  run: () => Promise<T> | T
): Promise<T> => {
  const endStep = context.startStep?.(name);

  try {
    return await timeStage(context, name, run);
  } finally {
    endStep?.();
  }
};

/** `timeStep` for a stage that is also announced as the audit's progress. */
export const announcedStage = async <T>(
  context: Pick<
    FlowContext,
    'auditFolder' | 'effects' | 'stage' | 'startStep' | 'state'
  >,
  name: string,
  run: () => Promise<T> | T
): Promise<T> => {
  context.stage?.(name);

  return timeStep(context, name, run);
};
