// The account's usage windows as the session knows them: their figures, the
// percentages where a person wants them yellow and red, what this session has
// shown or been told about each, what a headless run is told, and the
// /gaia-limits command.
//
// Claude Code follows `$` across files only into `function` declarations, so
// every function that takes it here is one.

const COMMAND_TIMEOUT_MILLISECONDS = 5000;
export const PAUSE_PERCENTAGE = 99;
// Two reports of one window can name slightly different resets.
const SAME_WINDOW_MILLISECONDS = 600000;
export const WINDOW_NAMES = {five_hour: '5-hour', seven_day: '7-day'};
const POLICY_FILE =
  ".claude/doctrine/rate-limit-checkpoint.md, in the repository's root,";
export const SAVE_STEPS = `finish the current step, save the state as ${POLICY_FILE} says, and stop the background agents and workflows you started`;
const DISPATCH_TOOLS = new Set(['Agent', 'Task', 'Workflow']);

let reportedWindows = [];
// What `rate-limits.sh levels` last printed, or undefined until a read succeeds.
let levels;
let levelsReading;
// What this session has shown, told or been answered about each window.
let windowChoices = [];

// The checkout comes from the plugin's own folder, since this file also runs
// from the copy in an app's folder and the session's directory can change.
export async function findCheckout($) {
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
}

export async function runRateLimits($, commandArguments) {
  const root = await findCheckout($);

  if (root === '') return undefined;

  return $.process.run(
    ['bash', `${root}/.gaia/scripts/rate-limits.sh`, ...commandArguments],
    {cwd: root, timeoutMs: COMMAND_TIMEOUT_MILLISECONDS}
  );
}

// Returns whether the read succeeded. A failed one keeps the percentages read
// before it, so one slow run does not turn off the pause.
async function readLevels($) {
  try {
    const result = await runRateLimits($, ['levels']);

    if (result?.exitCode !== 0) return false;

    levels = JSON.parse(result.stdout);

    return true;
  } catch {
    return false;
  }
}

// A figure can fall before its reset, as on a larger plan, and the window then
// starts over. A person's "don't pause" still holds until the reset. While a
// pause stands, its promise is not made again, so no window starts over.
async function startOverFallenWindows($, isPauseStanding) {
  if (levels === undefined || isPauseStanding()) return;

  for (const window of findLiveWindows(await $.clock.now())) {
    const {red, yellow} = levels[window.kind];

    // Yellow can be set above red, and a figure still at red has not fallen.
    if (window.percentage < Math.min(yellow, red, PAUSE_PERCENTAGE)) {
      Object.assign(findChoice(window), {
        isHidden: false,
        isPauseTold: false,
        isTold: false,
      });
    }
  }
}

export async function keepReport($, {changed, rateLimits}, isPauseStanding) {
  reportedWindows = rateLimits;

  if (levels === undefined || changed.includes('rateLimits')) {
    levelsReading = readLevels($);
  }

  await levelsReading;
  await startOverFallenWindows($, isPauseStanding);
}

// The answer that made a tool call brought new figures, and Claude Code reports
// them in an event only later.
export async function refreshWindows($, isPauseStanding) {
  reportedWindows = (await $.session.usage()).rateLimits;
  if (levels === undefined) levelsReading = readLevels($);

  await levelsReading;
  await startOverFallenWindows($, isPauseStanding);
}

export const forgetWindows = () => {
  reportedWindows = [];
  windowChoices = [];
};

const padTwoDigits = (value) => String(value).padStart(2, '0');

// The time alone, or with its day when the reset is not today.
export const describeReset = (resetsAt, now) => {
  const reset = new Date(resetsAt);
  const time = `${padTwoDigits(reset.getHours())}:${padTwoDigits(reset.getMinutes())}`;

  if (reset.toDateString() === new Date(now).toDateString()) return time;

  return `${reset.toLocaleDateString('en-US', {weekday: 'long'})} ${time}`;
};

export const findChoice = ({kind, resetsAt}) => {
  const found = windowChoices.find(
    (choice) =>
      choice.kind === kind &&
      Math.abs(choice.resetsAt - resetsAt) <= SAME_WINDOW_MILLISECONDS
  );

  if (found) return found;

  const choice = {
    isHidden: false,
    isPauseOff: false,
    isPauseTold: false,
    isTold: false,
    kind,
    resetsAt,
  };

  windowChoices.push(choice);

  return choice;
};

// Call this, then the function it returns: the one that returns takes back the
// "told" marks made between those two calls, and none made later.
export const keepToldMarks = () => {
  const before = new Map(windowChoices.map((choice) => [choice, {...choice}]));

  return () => {
    const made = windowChoices.flatMap((choice) =>
      ['isPauseTold', 'isTold']
        .filter((mark) => choice[mark] && !before.get(choice)?.[mark])
        .map((mark) => [choice, mark])
    );

    return () => {
      for (const [choice, mark] of made) choice[mark] = false;
    };
  };
};

export const keepLastReset = (windows) =>
  windows.toSorted((first, second) => second.resetsAt - first.resetsAt)[0];

// Claude Code reports the last figures again until a new answer comes, so a
// window whose reset has passed says nothing any more.
export const findLiveWindows = (now) =>
  reportedWindows
    .filter(({kind}) => Object.hasOwn(WINDOW_NAMES, kind))
    .map(({kind, percentUsed, resetsAt}) => ({
      kind,
      percentage: Math.round(percentUsed),
      resetsAt: Date.parse(resetsAt),
    }))
    .filter(({resetsAt}) => resetsAt > now);

export const isAtRed = ({kind, percentage}) =>
  levels !== undefined &&
  percentage >= Math.min(levels[kind].red, PAUSE_PERCENTAGE);

// A headless run ends with its turn, so nothing could start it again, and it is
// told to stop only where much new use would begin.
export async function stopHeadlessRun($, tool) {
  if (!DISPATCH_TOOLS.has(tool)) return undefined;

  const now = await $.clock.now();
  const window = findLiveWindows(now).find(
    (liveWindow) => liveWindow.kind === 'five_hour' && isAtRed(liveWindow)
  );

  if (window === undefined || findChoice(window).isTold) return undefined;

  findChoice(window).isTold = true;

  return `The 5-hour usage limit is at ${window.percentage}%, and nobody is here to answer. Start nothing new: ${SAVE_STEPS}. Then end the run, and say that the limit resets at ${describeReset(window.resetsAt, now)} and how to go on.`;
}

const describeLevels = () =>
  Object.entries(WINDOW_NAMES)
    .map(
      ([kind, name]) =>
        `${name}: yellow from ${levels[kind].yellow}%, red from ${levels[kind].red}%`
    )
    .join('\n');

const LIMITS_HELP =
  'Yellow and red color the status bar. At red, GAIA also shows its usage message.\nTo change a window, type for example: /gaia-limits 5-hour 75 90';

export async function runLimitsCommand($, typed) {
  const words = typed.replaceAll('%', '').split(/\s+/).filter(Boolean);

  let saved;

  if (words.length > 0) {
    const [name, yellow, red] = words;
    const kind = Object.keys(WINDOW_NAMES).find(
      (windowKind) => WINDOW_NAMES[windowKind] === name
    );
    const isComplete =
      kind !== undefined &&
      words.length === 3 &&
      [yellow, red].every((word) => /^(?:[1-9]\d?|100)$/.test(word));

    if (!isComplete) {
      return 'Nothing changed. Type the window, 5-hour or 7-day, then the yellow and the red percentage, each from 1 to 100: /gaia-limits 5-hour 75 90';
    }

    const result = await runRateLimits($, ['write-levels', kind, yellow, red]);

    if (result?.exitCode !== 0) {
      return 'Nothing changed: the percentages could not be saved.';
    }

    saved = {kind, red: Number(red), yellow: Number(yellow)};
  }

  if (!(await readLevels($))) return 'The percentages could not be read.';

  // The reader drops the whole file over one field it does not know, or when a
  // folder above it is a symlink.
  const isIgnored =
    saved !== undefined &&
    (levels[saved.kind].yellow !== saved.yellow ||
      levels[saved.kind].red !== saved.red);
  const warning =
    isIgnored ?
      "\nSaved, but these percentages do not count: .gaia/local/protected/autonomy.json holds a field GAIA does not know, or the main checkout's .gaia or .gaia/local folder is a symlink. Remove that field, or use a real folder, to use them."
    : '';

  return `${describeLevels()}\n${LIMITS_HELP}${warning}`;
}
