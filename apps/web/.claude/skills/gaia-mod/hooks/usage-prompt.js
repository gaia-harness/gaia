// What a prompt does to a usage pause or a stop that stands, what Claude reads
// beside it, and how a refused prompt's changes are put back.
//
// Claude Code follows `$` across files only into `function` declarations, so
// every function that takes it here is one.

import {
  endStop,
  isPaused,
  putBackStop,
  readPauseState,
  setPause,
  updateMessage,
  watchReset,
} from './usage-pause.js';
import {describeReset, keepToldMarks} from './usage-windows.js';

// What the person themselves writes: in a terminal, over Remote Control, in an
// app that runs Claude Code, or from Slack.
export const PERSON_ORIGINS = new Set(['bridge', 'composer', 'sdk', 'slack-ping']);
// The tool Claude records the person's typed answer with.
export const ANSWER_TOOL = 'usage_answer';

const isFromPerson = ({isMeta, origin}) =>
  isMeta !== true && PERSON_ORIGINS.has(origin.kind);

// What a prompt can start or end, as it stands before the prompt.
export const holdPromptState = () => ({
  ...readPauseState(),
  keepOwnMarks: keepToldMarks(),
});

// What the prompt itself left, taken as it goes on.
export const holdLeftState = ({keepOwnMarks}) => ({
  ...readPauseState(),
  restoreToldMarks: keepOwnMarks(),
});

// Claude reads neither a refused prompt nor its notes, so what the prompt
// changed is put back. A change made since by anything else stands.
export async function restorePromptState($, held, left) {
  left.restoreToldMarks();

  const now = readPauseState();

  if (now.stopChangeCount === left.stopChangeCount) {
    putBackStop(held.isStopAsked);
  }

  if (now.cancelCount === held.cancelCount && now.pause === left.pause) {
    setPause($, held.pause);
  }

  if (isPaused()) watchReset($);
  await updateMessage($);
}

// What Claude reads beside a prompt about a pause or a stop that stands.
export async function notePrompt($, event) {
  const isPersonWriting = isFromPerson(event);

  // With a `turnId`, the words enter a turn that is still running, and only
  // Claude can tell whether they take back a stop or a pause.
  if (isPersonWriting && event.turnId === undefined) endStop();

  const {isStopAsked, pause} = readPauseState();

  if (pause === undefined && !isStopAsked) return [];

  // Claude Code holds a pressed nudge's command until the turn ends, so one
  // pressed before a pause or a stop can enter after it. The mod's other prompts
  // that get this far ask for the pause or the stop.
  const isFromHere = event.origin.name === $.plugin.name;
  const isPressedCommand = isFromHere && event.command !== undefined;

  if (isFromHere && !isPressedCommand) return [];

  if (isStopAsked) {
    if (isPersonWriting) {
      return [
        `The person wrote into this turn after choosing to save and stop. You still stop, and nothing starts you again. Record what they want with the ${ANSWER_TOOL} tool: keep_going when they ask you to go on, do_not_pause only when they ask you to work on without a pause. For anything else, record nothing, add what they ask to the saved state, and say in one short line that it waits until they tell you to go on.`,
      ];
    }

    return [
      `The person chose to save and stop, and ${isPressedCommand ? 'pressed this button before that' : 'has not asked you to go on since. This does not come from them'}, so do not act on it now. Add it to the saved state if it matters later, and end the turn.`,
    ];
  }

  const reset = describeReset(pause.window.resetsAt, await $.clock.now());

  if (!isPersonWriting) {
    return [
      `You are still paused until ${reset}, and ${isPressedCommand ? 'the person pressed this button before the pause' : 'this does not come from the person'}. Do not act on it now. Add it to the saved state if it matters after the reset, and end the turn.`,
    ];
  }

  if (event.turnId !== undefined) {
    return [
      `The person wrote into this turn while the usage pause stands. You still pause, and GAIA still starts you again after the reset at ${reset}. Record what they want with the ${ANSWER_TOOL} tool: keep_going for the words "keep going", which only take the message away, do_not_pause only when they ask you to work on without a pause, save_and_stop when they want you to stop and wait for them. For anything else, record nothing, add what they ask to the saved state, and say in one short line that you do it after the reset.`,
    ];
  }

  setPause($, undefined);

  return [
    `The person wrote during the usage pause, so GAIA no longer starts you again after the reset at ${reset}. Say that in one short line, then do what they ask.`,
  ];
}
