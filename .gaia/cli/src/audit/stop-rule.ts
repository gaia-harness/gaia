/**
 * The stop on a pull request that does not converge: once enough audit runs in
 * a row have parked on findings to fix, the next one waits for a person's word.
 */
import {isRecorderChanged} from './accept-recorder.js';
import {
  acceptedPark,
  acceptsOfEveryFinding,
  didParkRunEveryStage,
} from './accept.js';
import type {Effects} from './effects.js';
import type {RecordContext, RunEntry} from './run-record.js';
import {readPastRuns, runsTable} from './run-tally.js';

export const AFTER_STOP_FLAG = '--after-stop';

/** How many runs in a row may park on findings to fix before the next one waits. */
const PARKS_BEFORE_STOP = 3;

type CountedRun = Pick<
  RunEntry,
  'after_stop' | 'stopped_on_findings' | 'verdict'
>;

// Since the last clean verdict or the last run a person's word started. A run
// that ended any other way neither counts nor resets.
const parksInARow = (runs: readonly CountedRun[]): number => {
  let parks = 0;

  for (const run of runs) {
    if (run.verdict === 'clean' || run.after_stop === true) parks = 0;
    if (run.stopped_on_findings === true) parks += 1;
  }

  return parks;
};

/** Why the pull request's next run waits for a person's word; undefined when it may start. `runs` is this pull request's, oldest first. */
export const stopReason = (runs: readonly CountedRun[]): string | undefined => {
  const parks = parksInARow(runs);

  return parks < PARKS_BEFORE_STOP ? undefined : (
      `${parks} audit runs in a row parked on findings to fix`
    );
};

/** The line that says the next run waits for a person's word, once it does. */
export const stopLine = (
  context: RecordContext,
  pr: number
): string | undefined => {
  const reason = stopReason(readPastRuns(context, pr));

  return reason === undefined ? undefined : (
      `${reason}, so the next one needs a person's word: once they give it, add ${AFTER_STOP_FLAG}`
    );
};

/** What a refused run prints: why, each run so far, and how a person goes on. Undefined when it may start. */
const stopMessage = (
  context: RecordContext,
  pr: number
): string | undefined => {
  const runs = readPastRuns(context, pr);
  const reason = stopReason(runs);

  if (reason === undefined) return undefined;

  return [
    `${reason}, so this one did not start`,
    '',
    ...runsTable(runs),
    '',
    `Only a person decides to go on. Once they do, run the same command with ${AFTER_STOP_FLAG}.`,
  ].join('\n');
};

/**
 * Whether a person's accepts end this run, and the refusal when it waits for
 * their word. Accepts of every finding of the last park are that word already.
 */
export const checkAccepts = (
  effects: Effects,
  {
    isAfterStop = false,
    mainRoot,
    pr,
    root,
  }: {isAfterStop?: boolean; mainRoot: string; pr: number; root: string},
  {base, head}: {base: string; head: string}
): {isAfterStop: boolean; isEndedByAccept: boolean; refusal?: string} => {
  const accept = {base, effects, mainRoot, pr};
  // The recorder diff comes last: git runs only when an accept could count.
  const isAccepted =
    acceptsOfEveryFinding(accept, head) !== undefined &&
    !isRecorderChanged({base, effects, root}, head);
  const stop = stopMessage({effects, mainRoot}, pr);

  return {
    isAfterStop: isAfterStop && stop !== undefined,
    // An accepted park with `isEveryStageRun` set ends this run with no CI wait,
    // and it may have parked without one, so every required check must already
    // have passed.
    isEndedByAccept:
      isAccepted &&
      acceptedPark(accept, head) !== undefined &&
      didParkRunEveryStage(accept),
    refusal: isAfterStop || isAccepted ? undefined : stop,
  };
};
