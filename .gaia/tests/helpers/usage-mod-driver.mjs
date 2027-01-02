// Runs the usage mod as Claude Code would, without a session: loads its hooks
// module, answers the few engine calls it makes, and plays a list of steps.
//
//   node usage-mod-driver.mjs <mod folder> '<steps JSON>'
//
// Commands the mod starts run for real. The steps, and what each prints:
// - {"measure": [<rate limit>...], "session": "<id>"}: the number of write
//   commands it started, then what the hook returned.
// - {"command": ["argv", ...]}: runs between two other steps. Nothing.
// - {"elapse": <milliseconds>}: moves the mod's clock forward. Nothing.
// - {"event": "<name>", "input": {...}, "surfaces": [...]}: the number of
//   commands the mod started. Left out, the surfaces stay as they were.
// - {"draw": {"surface": "<name>", "bodyColumns": <n>, "hasSurvey": <bool>}}:
//   `engine` when the mod leaves the row to Claude Code, else the row's
//   alignment and wrapping, then its texts, buttons in brackets.
// - {"press": "<button key>"}: presses it twice in the last drawn row, draws the
//   row again as during a turn, lets the command start, and presses it again.
//   Prints that second row, then each command the mod ran.
// - {"refuse": "<button key>"}: presses it, has the command refused, and prints
//   what the mod told the person.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const [folder, stepsText] = process.argv.slice(2);
const {modules} = JSON.parse(
  readFileSync(path.join(folder, 'hooks/hooks.json'), 'utf8')
);
const {register} = await import(
  pathToFileURL(path.join(folder, 'hooks', modules[0])).href
);

let sessionId = '';
let writeCount = 0;
let processCount = 0;
let surfaces = [];
let lastRow;
let ranCommands = [];
let startCommand = () => {};
let refuseCommand = () => {};
let lastDraw;
let toasts = [];
let elapsedMilliseconds = 0;
const realNow = Date.now;

Date.now = () => realNow() + elapsedMilliseconds;

const run = async ([command, ...args], {cwd, timeoutMs} = {}) => {
  processCount += 1;
  if (args.includes('write')) writeCount += 1;
  const child = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
  });

  if (child.error) throw child.error;

  return {
    exitCode: child.status ?? 1,
    stderr: child.stderr,
    stdout: child.stdout,
  };
};

const engine = {
  command: {
    run: ({command}) => {
      ranCommands.push(command);

      return new Promise((resolve, reject) => {
        startCommand = resolve;
        refuseCommand = reject;
      });
    },
  },
  plugin: {root: folder},
  process: {run},
  session: {
    cwd: async () => folder,
    id: async () => sessionId,
    surfaces: async () => surfaces,
  },
  ui: {
    invalidate: () => {},
    resolve: () => ({Box: 'Box', Button: 'Button', Text: 'Text'}),
    toast: (text) => toasts.push(text),
  },
};

globalThis.h = (element, props, ...children) => ({
  children: children.filter((child) => child !== null),
  element,
  props,
});

// The mod answers an event before its own work is done.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const describeRow = ({children, props}) =>
  [
    `${props.justifyContent} ${props.flexWrap}`,
    ...children.map(({children: texts, element, props: {label}}) =>
      element === 'Button' ? `[${label}]` : texts.join('')
    ),
  ].join(' | ');

const draw = ({surface, ...props}) =>
  hooks.get('ui.render')(
    engine,
    Object.freeze({props, surface}),
    () => 'engine'
  );

const findButton = (buttonKey) =>
  lastRow.children.find(({props: {key}}) => key === buttonKey).props;

const hooks = new Map();

// A hook comes with or without a matcher.
register((event, ...rest) => hooks.set(event, rest.at(-1)));

for (const step of JSON.parse(stepsText)) {
  if (step.command) {
    const child = spawnSync(step.command[0], step.command.slice(1));

    if (child.status !== 0) throw new Error(`step failed: ${step.command}`);
  } else if (step.elapse) {
    elapsedMilliseconds += step.elapse;
  } else if (step.event) {
    surfaces = step.surfaces ?? surfaces;
    processCount = 0;
    await hooks.get(step.event)(
      engine,
      Object.freeze(step.input ?? {}),
      async (event) => event
    );
    await settle();
    process.stdout.write(`${processCount}\n`);
  } else if (step.draw) {
    lastDraw = step.draw;
    lastRow = draw(lastDraw);
    process.stdout.write(
      `${lastRow === 'engine' ? lastRow : describeRow(lastRow)}\n`
    );
  } else if (step.press) {
    const {onPress} = findButton(step.press);

    ranCommands = [];
    onPress();
    onPress();
    process.stdout.write(
      `${describeRow(draw({...lastDraw, isWorking: true}))}\n`
    );
    startCommand();
    await settle();
    onPress();
    process.stdout.write(`${ranCommands.join(' ')}\n`);
  } else if (step.refuse) {
    toasts = [];
    findButton(step.refuse).onPress();
    refuseCommand(new Error('refused'));
    await settle();
    process.stdout.write(`${toasts.join(' ')}\n`);
  } else {
    sessionId = step.session;
    writeCount = 0;
    const event = Object.freeze({changed: ['cost'], rateLimits: step.measure});
    const result = await hooks.get('session.measure')(
      engine,
      event,
      async ({changed}) => ({changed})
    );

    process.stdout.write(`${writeCount} ${JSON.stringify(result)}\n`);
  }
}
