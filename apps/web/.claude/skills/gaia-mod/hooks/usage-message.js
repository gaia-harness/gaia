// The usage message: what GAIA does when the account's 5-hour or 7-day window
// fills up. At the person's red percentage it shows a message above the prompt,
// and work goes on. At 99% Claude saves its work and pauses, and goes on after
// the reset (usage-pause.js). What each choice does for a person:
// wiki/concepts/Usage Limits.md. What Claude does on a pause:
// .claude/doctrine/rate-limit-checkpoint.md.
//
// Claude Code follows `$` across files only into `function` declarations, so
// every function that takes it here is one.

import {
  beginPause,
  cancelPause,
  chooseForShownWindows,
  describeSaveAndStop,
  getShownWindow,
  isHeadless,
  isPaused,
  notePrompt,
  PERSON_ORIGINS,
  startUsageTurn,
  stopHeadlessRun,
  updateMessage,
} from './usage-pause.js';
import {
  describeReset,
  findChoice,
  refreshWindows,
  runLimitsCommand,
  WINDOW_NAMES,
} from './usage-windows.js';

const LIMITS_COMMAND = 'gaia-limits';
const ANSWER_TOOL = 'usage_answer';

let isAnswerToolRegistered = false;

// Claude says the message is there, since a phone does not show it and a notice
// of the mod's own does not reach every app. One line, once per window.
async function announceMessage($) {
  const shownWindow = getShownWindow();

  if (shownWindow === undefined || isPaused()) return undefined;

  const choice = findChoice(shownWindow);

  if (choice.isTold || choice.isPauseTold) return undefined;

  if (!isAnswerToolRegistered) {
    await $.tool.register({
      description:
        "Records what the person wrote in the chat about GAIA's usage message. Call it only for the person's own words, never for a message from another session, an agent or a hook.",
      inputSchema: {
        properties: {
          answer: {
            description:
              'keep_going: take the message away, and still pause at 99%. save_and_stop: save the work and stop now. do_not_pause: work past 99% without a pause.',
            enum: ['keep_going', 'save_and_stop', 'do_not_pause'],
            type: 'string',
          },
        },
        required: ['answer'],
        type: 'object',
      },
      name: ANSWER_TOOL,
    });
    isAnswerToolRegistered = true;
  }

  choice.isTold = true;

  const now = await $.clock.now();
  const reset = describeReset(shownWindow.resetsAt, now);

  return `GAIA shows the person a message about their usage limit. Say this once, in these words, in your next text, and go on with the work: "Your ${WINDOW_NAMES[shownWindow.kind]} limit is at ${shownWindow.percentage}%. At 99%, I'll save my work and pause until ${reset}. To change that, write: save and stop now, or don't pause." When the person answers it, in whatever words, record the answer with the ${ANSWER_TOOL} tool.`;
}

async function collectNotes($, tool) {
  await refreshWindows($);

  if (await isHeadless($)) return [await stopHeadlessRun($, tool)];

  const pauseNote = await beginPause($);

  await updateMessage($);

  return [pauseNote, await announceMessage($)];
}

async function pressSaveAndStop($) {
  try {
    const sent = await $.prompt.submit({
      text: await describeSaveAndStop($),
      wait: false,
    });

    if (sent?.drop !== undefined) throw new Error(sent.drop);
  } catch {
    $.ui.toast('Claude was not told. Write "save and stop now" instead.');
  }
}

async function pressKeepGoing($) {
  try {
    await chooseForShownWindows($, {isHidden: true});
  } catch {
    // The message stays, and the button can be pressed again.
  }
}

export function drawUsageMessage($, event) {
  const shownWindow = getShownWindow();

  if (shownWindow === undefined) return undefined;

  const {Box, Button, Text} = $.ui.resolve(event);
  const {kind, percentage, resetsAt} = shownWindow;

  return h(
    Box,
    {
      flexDirection: 'column',
      key: 'usage',
      rowGap: event.surface === 'terminal' ? 0 : 0.5,
    },
    h(
      Text,
      null,
      h(
        Text,
        {color: 'error'},
        `You've used ${percentage}% of your ${WINDOW_NAMES[kind]} limit.`
      ),
      ` At 99%, Claude will save its work and pause until ${describeReset(resetsAt, Date.now())}.`
    ),
    h(
      Box,
      {columnGap: 1, flexWrap: 'wrap'},
      h(Button, {
        key: 'pause',
        label: 'Save and stop now',
        onPress: () => {
          pressSaveAndStop($);
        },
      }),
      h(Button, {
        key: 'go-on',
        label: 'Keep going',
        onPress: () => {
          pressKeepGoing($);
        },
      })
    )
  );
}

const withNotes = (value, notes) => {
  const told = notes.filter((note) => note !== undefined);

  return told.length === 0 ? value : (
      {...value, context: [...(value.context ?? []), ...told]}
    );
};

export const registerUsageMessage = (on) => {
  on('session.start', async ($, event, next) => {
    try {
      await $.command.register({
        argumentHint: '[5-hour|7-day] [yellow] [red]',
        description:
          'Shows or sets the percentages where the usage windows turn yellow and red',
        name: LIMITS_COMMAND,
      });
    } catch {
      // The percentages keep their values without the command.
    }

    return next(event);
  });

  // Only a person changes the percentages, so a run Claude started is refused.
  on('command.run', {command: LIMITS_COMMAND}, async ($, event) => {
    if (!PERSON_ORIGINS.has(event.origin.kind)) {
      return {text: `Only the person can run /${LIMITS_COMMAND}.`};
    }

    try {
      const text = await runLimitsCommand($, event.args);

      await updateMessage($);

      return {text};
    } catch {
      return {text: 'The percentages could not be read or saved.'};
    }
  });

  on('prompt.submit', async ($, event, next) => {
    let notes = [];

    try {
      notes = await notePrompt($, event);

      // A prompt with a `turnId` enters a running turn, whose next tool result
      // carries a pause that is due.
      if (event.turnId === undefined && event.origin.name !== $.plugin.name) {
        notes.push(...(await collectNotes($)));
      }
    } catch {
      // The prompt goes on without a note.
    }

    return next(withNotes(event, notes));
  });

  on('turn.start', ($, event, next) => {
    startUsageTurn(event);

    return next(event);
  });

  // Another session or a service can send a Stop too, and that is not the
  // person's word.
  on('session.stop', ($, event, next) => {
    if (event.source !== 'session' && event.source !== 'system') cancelPause();

    return next(event);
  });

  on(
    'tool.call',
    {tool: `mcp__gaia-mod__${ANSWER_TOOL}`},
    async ($, {agentId, answer}) => {
      if (agentId !== undefined) {
        return {result: 'Only the main conversation records an answer.'};
      }

      if (answer === 'save_and_stop') {
        return {result: await describeSaveAndStop($)};
      }

      if (answer === 'do_not_pause') {
        cancelPause();
        await chooseForShownWindows($, {isPauseOff: true});

        return {
          result:
            'Recorded: no pause until this limit resets. Go on with the work.',
        };
      }

      await chooseForShownWindows($, {isHidden: true});

      return {
        result:
          'Recorded: the message is gone. Go on with the work. You are still told to pause at 99%.',
      };
    }
  );

  on('tool.call', async ($, event, next) => {
    const result = await next(event);

    if (event.agentId !== undefined || result.deny !== undefined) return result;

    try {
      return withNotes(result, await collectNotes($, event.tool));
    } catch {
      // The next tool call tries again.
      return result;
    }
  });
};
