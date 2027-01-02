// GAIA's part inside Claude Code. It does two jobs, and an error in one leaves
// the other working:
// - It stores the account's usage windows for the session, through the write
//   command of .gaia/scripts/rate-limits.sh. It is the only writer of that
//   reading: no hook input or transcript carries the figures, and this API has
//   them in the terminal, in headless runs and in Claude Desktop.
// - It draws GAIA's nudges as buttons above the prompt, from the list
//   .gaia/statusline/nudges-json.sh prints. Which nudges are due, their order
//   and their texts are decided there, never here.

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

// The checkout comes from the plugin's own folder, since this file also runs
// from the copy in an app's folder and the session's directory can change.
const findCheckout = async ($) => {
  const checkout = await $.process.run(
    // With `GIT_DIR` set and no work tree named, git prints the `-C` folder
    // itself, so the inherited variables are dropped.
    [
      'env',
      ...['-u', 'GIT_DIR', '-u', 'GIT_WORK_TREE', '-u', 'GIT_COMMON_DIR'],
      ...['git', '-C', $.plugin.root, 'rev-parse', '--show-toplevel'],
    ],
    {timeoutMs: COMMAND_TIMEOUT_MILLISECONDS}
  );

  return checkout.exitCode === 0 ? checkout.stdout.trim() : '';
};

const writeReading = async ($, sessionId, reading) => {
  const root = await findCheckout($);

  if (root === '') return false;

  const {exitCode} = await $.process.run(
    [
      'bash',
      `${root}/.gaia/scripts/rate-limits.sh`,
      'write',
      sessionId,
      reading,
    ],
    {cwd: root, timeoutMs: COMMAND_TIMEOUT_MILLISECONDS}
  );

  return exitCode === 0;
};

const readNudges = async ($, root, flags, timeoutMs) => {
  const {exitCode, stdout} = await $.process.run(
    [
      'bash',
      `${root}/.gaia/statusline/nudges-json.sh`,
      ...flags,
      await $.session.cwd(),
    ],
    {cwd: root, timeoutMs}
  );

  if (exitCode !== 0) throw new Error('the nudges could not be read');

  return JSON.parse(stdout);
};

// Claude Code checks each use of `$`, and only follows it into functions at the
// top of this file, so what these share is kept here too.
let currentNudges = [];
let isRefreshing = false;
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

    if (isRefreshing) return;

    isRefreshing = true;

    try {
      showNudges(
        $,
        await readNudges($, root, ['--refresh'], REFRESH_TIMEOUT_MILLISECONDS)
      );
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

  markCommand($, command, 'waiting for Claude');

  try {
    await $.command.run({command});
  } catch {
    markCommand($, command, undefined);
    $.ui.toast(`/${command} did not start. Type it to run it.`);

    return;
  }

  markCommand($, command, 'running');

  // A command that started no turn can be over already.
  const {state} = await $.session.info();

  if (state?.status === 'idle') endRunningCommands($);
};

const drawNudges = ($, event) => {
  if (currentNudges.length === 0 || !isDrawnOn(event.surface)) {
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

  // The turn's end does not wait for the list.
  on('turn.complete', ($, event, next) => {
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

  // `/clear` starts a new session in the same module.
  on('session.end', ($, event, next) => {
    if (event.reason === 'clear') {
      hasTurnEnded = false;
      $.ui.invalidate('ui.render');
    }

    return next(event);
  });

  on('ui.render', {component: 'AbovePrompt'}, ($, event, next) => {
    const row = event.props.hasSurvey ? undefined : drawNudges($, event);

    return row ?? next(event);
  });

  on('session.measure', async ($, event, next) => {
    const result = await next(event);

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
