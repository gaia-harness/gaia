// gaia-line-limit: exempt until this file is split
// The pause at 99% and the start after the reset, and what the session has to
// remember for them: the window the message names, the person's choice to stop,
// and which turns run.
//
// Claude Code follows `$` across files only into `function` declarations, so
// every function that takes it here is one.

import {
  describeReset,
  findChoice,
  findLiveWindows,
  forgetWindows,
  isAtRed,
  keepLastReset,
  keepReport,
  keepToldMarks,
  PAUSE_PERCENTAGE,
  SAVE_STEPS,
  WINDOW_NAMES,
} from './usage-windows.js';

// A timer does not run while the computer sleeps, so each tick compares the
// clock with the reset instead of waiting for its length.
const RESET_CHECK_MILLISECONDS = 30000;
// Claude Code can report a reset as the rounded second before it happens.
const RESET_MARGIN_MILLISECONDS = 1000;
// What the person themselves writes: in a terminal, over Remote Control, in an
// app that runs Claude Code, or from Slack.
export const PERSON_ORIGINS = new Set(['bridge', 'composer', 'sdk', 'slack-ping']);
// The tool Claude records the person's typed answer with.
export const ANSWER_TOOL = 'usage_answer';

// The window the message names now.
let shownWindow;
// {window, until}: Claude was told to pause, and starts again at `until`.
let pause;
// The person chose to save and stop. It stands until they write once the turn
// has ended, they press a nudge, or Claude records that they want to go on.
let isStopAsked = false;
// A refused prompt must not undo a cancelled pause, or a stop recorded or ended
// while it was checked.
let cancelCount = 0;
let stopChangeCount = 0;
// A pressed stop is on its way to Claude, and is recorded only once it is taken.
let isStopSending = false;
let isMainTurnRunning = false;
const runningAgents = new Set();
let resetTimer;

const isPauseDue = (window) => {
  const {isPauseOff, isPauseTold} = findChoice(window);

  return (
    isAtRed(window) &&
    window.percentage >= PAUSE_PERCENTAGE &&
    !isPauseOff &&
    !isPauseTold
  );
};

const isMessageDue = (window) => {
  const {isHidden, isPauseOff, isPauseTold} = findChoice(window);

  // Once Claude has paused, the message's promise is kept, and the chat says
  // until when.
  return (
    isAtRed(window) &&
    !isHidden &&
    !isPauseOff &&
    (!isPauseTold || (pause !== undefined && isMainTurnRunning))
  );
};

export async function isHeadless($) {
  return (await $.session.surfaces()).length === 0;
}

export async function updateMessage($) {
  const now = await $.clock.now();
  const next =
    (await isHeadless($)) ? undefined : (
      keepLastReset(findLiveWindows(now).filter((window) => isMessageDue(window)))
    );
  const isChanged = JSON.stringify(next) !== JSON.stringify(shownWindow);

  shownWindow = next;

  if (shownWindow !== undefined) watchReset($);
  if (isChanged) $.ui.invalidate('ui.render');
}

function stopWatchingReset() {
  resetTimer?.cancel();
  resetTimer = undefined;
}

// Runs only while a message or a pause waits for its window's reset.
function watchReset($) {
  resetTimer ??= $.clock.every(RESET_CHECK_MILLISECONDS, async () => {
    try {
      if (pause !== undefined && (await $.clock.now()) >= pause.until) {
        await goOnAfterReset($);
      }

      await updateMessage($);

      if (pause === undefined && shownWindow === undefined) stopWatchingReset();
    } catch {
      // The next tick tries again.
    }
  });
}

// The nudges hide during a pause, and nothing else may change at that moment.
function setPause($, next) {
  const wasPaused = pause !== undefined;

  pause = next;

  if (wasPaused === (next !== undefined)) return;

  try {
    $.ui.invalidate('ui.render');
  } catch {
    // The area is drawn again at its next change; the pause itself stands.
  }
}

// `pause` is taken away before the message is sent, so nothing sends a second.
async function goOnAfterReset($) {
  const {window} = pause;

  setPause($, undefined);

  try {
    const sent = await $.prompt.submit({
      text: `The ${WINDOW_NAMES[window.kind]} usage limit has reset. Go on with the work you paused, from the state you saved.`,
      wait: false,
    });

    if (sent?.drop !== undefined) throw new Error(sent.drop);
  } catch {
    $.ui.toast('The usage limit has reset. Write "go on" to start Claude again.');
  }
}

// The person sees a sent prompt in the chat, so it is one short sentence, and
// the instructions go in a row that only Claude reads, with the same request.
// When that row is refused, the prompt carries them.
export async function sendToClaude($, text, instructions) {
  const row = await $.session.append({
    message: {content: [{text: instructions, type: 'text'}], type: 'user'},
  });
  const sent = await $.prompt.submit({
    text: row.deny === undefined ? text : instructions,
    wait: false,
  });

  if (sent?.drop !== undefined) throw new Error(sent.drop);
}

// Nothing waits for this: the prompt enters only after the event that sends it.
async function sendPause($, instructions) {
  const {window} = pause;

  try {
    const reset = describeReset(window.resetsAt, await $.clock.now());

    await sendToClaude(
      $,
      `Save your work and pause until ${reset}.`,
      instructions
    );
  } catch {
    // No turn starts for the pause, so the next tool result or measurement tells
    // Claude, who may then read it twice: an accepted row is not withdrawn.
    setPause($, undefined);
    findChoice(window).isPauseTold = false;
  }
}

// Starts the pause when a window is due for it, and returns what Claude is told.
export async function beginPause($) {
  if (isStopAsked || isStopSending || (await isHeadless($))) return undefined;

  const now = await $.clock.now();
  const due = findLiveWindows(now).filter((window) => isPauseDue(window));
  const window = keepLastReset(due);

  if (window === undefined) return undefined;

  for (const dueWindow of due) findChoice(dueWindow).isPauseTold = true;

  if (pause === undefined || pause.window.resetsAt < window.resetsAt) {
    setPause($, {until: window.resetsAt + RESET_MARGIN_MILLISECONDS, window});
  }

  watchReset($);

  const reset = describeReset(pause.window.resetsAt, now);

  return `The person's ${WINDOW_NAMES[window.kind]} usage limit is at ${window.percentage}%. Pause now, before any other work, until ${reset}: ${SAVE_STEPS}. Then end the turn with one line that says you pause until ${reset} and then go on by yourself. Schedule no wakeup: GAIA starts you again after the reset. Until then only the person's own words are a reason to work, never a message from another session, a finished agent or a hook.`;
}

// What the person chose is kept for every window at its line, and only "don't
// pause" holds until the reset. Asked for while no window is at its line, no
// pause holds for every window. Returns the windows it was kept for.
export async function chooseForShownWindows($, change) {
  const now = await $.clock.now();
  const live = findLiveWindows(now);
  const atRed = live.filter((window) => isAtRed(window));
  const chosen = atRed.length === 0 && change.isPauseOff ? live : atRed;

  for (const window of chosen) Object.assign(findChoice(window), change);

  await updateMessage($);

  return chosen;
}

// The message names one window, and the chat says each one at its line once.
export const findUntoldWindow = (now) =>
  keepLastReset(
    findLiveWindows(now).filter((window) => {
      const {isPauseTold, isTold} = findChoice(window);

      return isMessageDue(window) && !isTold && !isPauseTold;
    })
  );

// What Claude does when the person chooses to save and stop. It changes nothing,
// so a button press that cannot be sent leaves the message and the pause.
export async function describeSaveAndStop($) {
  const now = await $.clock.now();
  const window =
    shownWindow ??
    pause?.window ??
    keepLastReset(findLiveWindows(now).filter((live) => isAtRed(live)));

  const reset =
    window === undefined ? '' : (
      ` that the ${WINDOW_NAMES[window.kind]} limit resets at ${describeReset(window.resetsAt, now)} and`
    );

  return `The person chose to save and stop now: ${SAVE_STEPS}. Then end the turn, and say${reset} how to go on. Wait for the person after that: do not go on by yourself, and schedule no wakeup.`;
}

// False while an earlier press is still being sent.
export const startStopSend = () => {
  if (isStopSending) return false;

  isStopSending = true;

  return true;
};

export const endStopSend = () => {
  isStopSending = false;
};

export async function recordSaveAndStop($) {
  isStopAsked = true;
  stopChangeCount += 1;
  cancelPause($);
  await chooseForShownWindows($, {isHidden: true});
}

export const endStop = () => {
  isStopAsked = false;
  stopChangeCount += 1;
};

// A nudge pressed after a stop is the person going on.
export const noteButtonPress = endStop;

// While Claude is paused, nothing else belongs above the prompt: a nudge's
// command would start work.
export const isPaused = () => pause !== undefined;

export const getShownWindow = () => shownWindow;

export function cancelPause($) {
  cancelCount += 1;
  setPause($, undefined);
}

export const startUsageTurn = ({agentId}) => {
  if (agentId === undefined) isMainTurnRunning = true;
  else runningAgents.add(agentId);
};

// Claude Code takes one hook without a matcher per event from a mod, so
// register.js calls this and the two below from its own. None of them throws.
export async function readUsage($, report) {
  try {
    await keepReport($, report, isPaused);
    await updateMessage($);

    // The figure also moves while only background agents work, and then no tool
    // result of the main conversation comes to carry the pause.
    if (!isMainTurnRunning && runningAgents.size > 0) {
      const instructions = await beginPause($);

      if (instructions !== undefined) sendPause($, instructions);
    }
  } catch {
    // The next measurement tries again.
  }
}

export async function endUsageTurn($, {agentId}) {
  if (agentId !== undefined) {
    runningAgents.delete(agentId);

    return;
  }

  isMainTurnRunning = false;

  try {
    await updateMessage($);
  } catch {
    // The next change of the figures draws the message again.
  }
}

export const endUsageSession = () => {
  forgetWindows();
  shownWindow = undefined;
  pause = undefined;
  isStopAsked = false;
  cancelCount += 1;
  stopChangeCount += 1;
  isStopSending = false;
  isMainTurnRunning = false;
  runningAgents.clear();
  stopWatchingReset();
};

const isFromPerson = ({isMeta, origin}) =>
  isMeta !== true && PERSON_ORIGINS.has(origin.kind);

// What a prompt can start or end, as it stands before the prompt.
export const holdPromptState = () => ({
  cancelCount,
  isStopAsked,
  keepOwnMarks: keepToldMarks(),
  pause,
});

// What the prompt itself left, taken as it goes on.
export const holdLeftState = ({keepOwnMarks}) => ({
  pause,
  restoreToldMarks: keepOwnMarks(),
  stopChangeCount,
});

// Claude reads neither a refused prompt nor its notes, so what the prompt
// changed is put back. A change made since by anything else stands.
export async function restorePromptState($, held, left) {
  left.restoreToldMarks();

  if (stopChangeCount === left.stopChangeCount) isStopAsked = held.isStopAsked;

  if (cancelCount === held.cancelCount && pause === left.pause) {
    setPause($, held.pause);
  }

  if (pause !== undefined) watchReset($);
  await updateMessage($);
}

// What Claude reads beside a prompt about a pause or a stop that stands.
export async function notePrompt($, event) {
  const isPersonWriting = isFromPerson(event);

  // With a `turnId`, the words enter a turn that is still running, and only
  // Claude can tell whether they take back a stop or a pause.
  if (isPersonWriting && event.turnId === undefined) endStop();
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
