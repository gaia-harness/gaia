import {drawAudits} from './audit-card.js';
import {
  endAuditSession,
  lookForAudits,
  watchAuditCommand,
} from './audit-progress.js';
import {
  drawUsageMessage,
  registerLimitsCommand,
  registerUsageMessage,
} from './usage-message.js';
import {
  endUsageSession,
  endUsageTurn,
  isPaused,
  noteButtonPress,
  readUsage,
} from './usage-pause.js';
import {findCheckout, runRateLimits} from './usage-windows.js';

// GAIA's part inside Claude Code. It does four jobs, and an error in one leaves
// the others working:
// - It stores the account's usage windows for the session, through the write
//   command of .gaia/scripts/rate-limits.sh. It is the only writer of that
//   reading: no hook input or transcript carries the figures, and this API has
//   them in the terminal, in headless runs and in Claude Desktop.
// - It draws GAIA's nudges as buttons above the prompt, from the list
//   .gaia/statusline/nudges-json.sh prints. Which nudges are due, their order
//   and their texts are decided there, never here.
// - It shows the usage message and pauses at the limit (the usage-*.js files).
// - It shows the progress of an audit this session started, above that message
//   (the audit-*.js files). The nudges show only when neither has anything to say.

const COMMAND_TIMEOUT_MILLISECONDS = 5000;
// A person can delete a wrong reading, so unmoved figures are stored again after
// this long. The write command changes nothing when the file still holds them.
const REWRITE_AFTER_MILLISECONDS = 300000;

// The refreshers reach the network and can take minutes; this is the longest the
// engine lets a command run.
const REFRESH_TIMEOUT_MILLISECONDS = 600000;
const COLUMN_GAP = 1;

// `resets_at` is NaN for a window with no reset time, which JSON writes as null,
// and the write command takes null as "no reset time".
const toReading = (rateLimits) =>
  JSON.stringify({
    windows: Object.fromEntries(
      rateLimits.map(({kind, percentUsed, resetsAt}) => [
        kind,
        {
          used_percentage: Math.round(percentUsed),
          resets_at: Math.floor(Date.parse(resetsAt) / 1000),
        },
      ])
    ),
  });

const writeReading = async ($, sessionId, reading) => {
  const result = await runRateLimits($, ['write', sessionId, reading]);

  return result?.exitCode === 0;
};

const readNudges = async ($, root, flags, timeoutMs) => {
  const {exitCode, stdout} = await $.process.run(
    [
      'bash',
      `${root}/.gaia/statusline/nudges-json.sh`,
      ...flags,
      await $.session.cwd(),
      await $.session.root(),
    ],
    {cwd: root, timeoutMs}
  );

  if (exitCode !== 0) throw new Error('the nudges could not be read');

  return JSON.parse(stdout);
};

// Claude Code checks each use of `$`, and in this file follows it only into
// functions at the top, so what these share is kept here too.
let currentNudges = [];
let isRefreshing = false;
// A turn can change what the running refresh has already read.
let hasTurnEndedDuringRefresh = false;
let hasTurnEnded = false;
// What each pressed command does now, until its turn has ended.
const pressedCommands = new Map();

// The statusline shows the nudges in a terminal, and no other app runs it.
//
// Claude Desktop holds every command until the person's first message and shows
// none of them, so presses before it would all run after an unrelated message.
// Where Claude Code does not draw the prompt box itself, a mod always reads it
// as empty, so filling in the command could overwrite the person's text.
const isDrawnOn = (surface) => surface !== 'terminal' && hasTurnEnded;

const showNudges = ($, nudges) => {
  const isChanged = JSON.stringify(nudges) !== JSON.stringify(currentNudges);

  currentNudges = nudges;

  if (isChanged) $.ui.invalidate('ui.render');
};

const updateNudges = async ($) => {
  try {
    const surfaces = await $.session.surfaces();

    if (!surfaces.some((surface) => isDrawnOn(surface))) return;

    const root = await findCheckout($);

    showNudges($, await readNudges($, root, [], COMMAND_TIMEOUT_MILLISECONDS));

    if (isRefreshing) {
      hasTurnEndedDuringRefresh = true;

      return;
    }

    isRefreshing = true;

    try {
      do {
        hasTurnEndedDuringRefresh = false;
        showNudges(
          $,
          await readNudges($, root, ['--refresh'], REFRESH_TIMEOUT_MILLISECONDS)
        );
      } while (hasTurnEndedDuringRefresh);
    } catch {
      // The list read above still stands. The next turn's end tries again.
    } finally {
      isRefreshing = false;
    }
  } catch {
    showNudges($, []);
  }
};

const markCommand = ($, command, mark) => {
  if (mark === undefined) pressedCommands.delete(command);
  else pressedCommands.set(command, mark);

  $.ui.invalidate('ui.render');
};

const endRunningCommands = ($) => {
  for (const [command, mark] of pressedCommands) {
    if (mark === 'running') markCommand($, command, undefined);
  }
};

// Claude Code holds the command until the session is idle and settles the call
// when it starts, or rejects it when the person stops the turn it waits for. A
// second press before the command's own turn has ended would run it twice.
const startCommand = async ($, command) => {
  if (pressedCommands.has(command)) return;

  noteButtonPress();
  markCommand($, command, 'waiting for Claude');

  try {
    await $.command.run({command});
  } catch {
    markCommand($, command, undefined);
    $.ui.toast(`/${command} did not start. Type it to run it.`);

    return;
  }

  markCommand($, command, 'running');

  // A command that started no turn can be over already. When that cannot be
  // read, a button that can be pressed again beats one that stays stuck.
  try {
    const {state} = await $.session.info();

    if (state?.status === 'idle') endRunningCommands($);
  } catch {
    endRunningCommands($);
  }
};

// An error in one part leaves the other one.
const drawPart = (draw) => {
  try {
    return draw();
  } catch {
    return undefined;
  }
};

// The area above the prompt, or undefined with no audit and no usage message.
const drawArea = ($, event) => {
  const parts = [
    ...(drawPart(() => drawAudits($, event)) ?? []),
    drawPart(() => drawUsageMessage($, event)),
  ].filter((part) => part !== undefined);

  if (parts.length === 0) return undefined;

  const {Box} = $.ui.resolve(event);

  return h(
    Box,
    {flexDirection: 'column', rowGap: event.surface === 'terminal' ? 0 : 1},
    ...parts
  );
};

const drawNudges = ($, event) => {
  if (currentNudges.length === 0 || isPaused() || !isDrawnOn(event.surface)) {
    return undefined;
  }

  const {Box, Button, Text} = $.ui.resolve(event);

  return h(
    Box,
    {columnGap: COLUMN_GAP, flexWrap: 'wrap', width: '100%'},
    ...currentNudges.map(({command, text}) => {
      const mark = pressedCommands.get(command);

      if (command === null) return h(Text, {key: text}, text);

      return mark === undefined ?
          h(Button, {
            key: command,
            label: text,
            onPress: () => {
              startCommand($, command);
            },
          })
        : h(Text, {key: command}, `${text}: ${mark}`);
    })
  );
};

export const register = (on) => {
  let lastWritten = '';
  let lastWrittenAt = 0;

  registerUsageMessage(on);

  // Claude Code takes one hook without a matcher per event from a mod. The
  // session's start does not wait for the look.
  on('session.start', async ($, event, next) => {
    await registerLimitsCommand($);
    lookForAudits($);

    return next(event);
  });

  // Before the command runs: one in the foreground ends only with its audit.
  on('tool.call', {tool: ['Bash', 'Monitor']}, ($, event, next) => {
    watchAuditCommand($, String(event.command));

    return next(event);
  });

  // The turn's end does not wait for the list.
  on('turn.complete', ($, event, next) => {
    endUsageTurn($, event);

    if (event.agentId === undefined) {
      hasTurnEnded = true;
      endRunningCommands($);
      updateNudges($);
    }

    return next(event);
  });

  // The end of a command that started no turn.
  on('session.state', ($, event, next) => {
    if (event.status === 'idle') endRunningCommands($);

    return next(event);
  });

  // `/clear` and `/resume` go on with another session in the same module.
  on('session.end', ($, event, next) => {
    endUsageSession();
    endAuditSession($, event.reason);

    if (event.reason === 'clear' || event.reason === 'resume') {
      hasTurnEnded = false;
      $.ui.invalidate('ui.render');
    }

    return next(event);
  });

  on('ui.render', {component: 'AbovePrompt'}, ($, event, next) => {
    if (event.props.hasSurvey) return next(event);

    return drawArea($, event) ?? drawNudges($, event) ?? next(event);
  });

  on('session.measure', async ($, event, next) => {
    const result = await next(event);

    await readUsage($, event);

    try {
      if (event.rateLimits.length > 0) {
        const sessionId = await $.session.id();
        const reading = toReading(event.rateLimits);
        // The figures belong to one session, and `/clear` starts another.
        const key = `${sessionId} ${reading}`;

        const isDue =
          key !== lastWritten ||
          Date.now() - lastWrittenAt >= REWRITE_AFTER_MILLISECONDS;

        if (isDue && (await writeReading($, sessionId, reading))) {
          lastWritten = key;
          lastWrittenAt = Date.now();
        }
      }
    } catch {
      // A missing reading only leaves GAIA's usage warnings out. The next
      // measurement tries again.
    }

    return result;
  });
};
