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
const NO_NUDGES = {nudges: [], place: 'statusline'};
// The terminal draws a button as `[ label ]`.
const BUTTON_FRAME_COLUMNS = 4;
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

const columnsOf = ({command, text}) =>
  text.length + (command === null ? 0 : BUTTON_FRAME_COLUMNS);

// How many nudges fit on one terminal line, in order, with the `+N` that stands
// for the rest.
const countFitting = (nudges, availableColumns) => {
  let usedColumns = 0;
  let fittingCount = 0;

  for (const [index, nudge] of nudges.entries()) {
    const hiddenCount = nudges.length - index - 1;
    const restColumns =
      hiddenCount === 0 ? 0 : COLUMN_GAP + `+${hiddenCount}`.length;

    usedColumns += columnsOf(nudge) + (index === 0 ? 0 : COLUMN_GAP);

    if (usedColumns + restColumns <= availableColumns) fittingCount = index + 1;
  }

  return fittingCount;
};

// Claude Code checks each use of `$`, and only follows it into functions at the
// top of this file, so what these share is kept here too.
let current = NO_NUDGES;
let isRefreshing = false;
let hasTurnEnded = false;
const startedCommands = new Set();

// A terminal shows the nudges in its statusline unless this machine chose the
// buttons, and never in both. No other app runs the statusline.
//
// Claude Desktop holds every command until the person's first message and shows
// none of them, so presses before it would all run after an unrelated message.
// Where Claude Code does not draw the prompt box itself, a mod always reads it
// as empty, so filling in the command could overwrite the person's text.
const isDrawnOn = (surface) =>
  surface === 'terminal' ? current.place === 'buttons' : hasTurnEnded;

const showNudges = ($, list) => {
  const isChanged = JSON.stringify(list) !== JSON.stringify(current);

  current = list;

  if (isChanged) $.ui.invalidate('ui.render');
};

const updateNudges = async ($) => {
  try {
    const surfaces = await $.session.surfaces();

    // A headless run draws nothing.
    if (surfaces.length === 0) return;

    const root = await findCheckout($);

    showNudges($, await readNudges($, root, [], COMMAND_TIMEOUT_MILLISECONDS));

    // Where the statusline shows the nudges, it starts the refreshers itself.
    if (isRefreshing || !surfaces.some((surface) => isDrawnOn(surface))) {
      return;
    }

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
    showNudges($, NO_NUDGES);
  }
};

// Claude Code holds the command until the session is idle and settles the call
// when it starts. A second press in the meantime would run it twice.
const startCommand = async ($, command) => {
  if (startedCommands.has(command)) return;

  startedCommands.add(command);
  $.ui.invalidate('ui.render');

  try {
    await $.command.run({command});
  } catch {
    $.ui.toast(`/${command} did not start. Type it to run it.`);
  } finally {
    startedCommands.delete(command);
    $.ui.invalidate('ui.render');
  }
};

const drawNudges = ($, event) => {
  if (current.nudges.length === 0 || !isDrawnOn(event.surface)) {
    return undefined;
  }

  const nudges = current.nudges.map((nudge) =>
    event.props.isWorking && startedCommands.has(nudge.command) ?
      {command: null, text: `${nudge.text}: waiting for Claude`}
    : nudge
  );

  const {Box, Button, Text} = $.ui.resolve(event);
  const isTerminal = event.surface === 'terminal';
  const shownCount =
    isTerminal ? countFitting(nudges, event.props.bodyColumns) : nudges.length;
  const hiddenCount = nudges.length - shownCount;

  return h(
    Box,
    {
      columnGap: COLUMN_GAP,
      flexWrap: isTerminal ? 'nowrap' : 'wrap',
      // In a terminal they keep the place the statusline gives them.
      justifyContent: isTerminal ? 'flex-end' : 'flex-start',
      width: '100%',
    },
    ...nudges.slice(0, shownCount).map(({command, text}) =>
      command === null ?
        h(Text, {key: text}, text)
      : h(Button, {
          key: command,
          label: text,
          onPress: () => {
            startCommand($, command);
          },
        })
    ),
    hiddenCount === 0 ? null : h(Text, {dimColor: true}, `+${hiddenCount}`)
  );
};

export const register = (on) => {
  let lastWritten = '';
  let lastWrittenAt = 0;

  // Neither waits for the list: the session's start and a turn's end would wait
  // with it.
  on('session.start', ($, event, next) => {
    updateNudges($);

    return next(event);
  });

  on('turn.complete', ($, event, next) => {
    if (event.agentId === undefined) {
      hasTurnEnded = true;
      updateNudges($);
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
        // `/clear` starts a new session in the same module.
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
