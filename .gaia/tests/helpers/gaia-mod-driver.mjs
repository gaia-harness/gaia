// Runs GAIA's mod as Claude Code would, without a session: loads its hooks
// module, answers the few engine calls it makes, and plays a list of steps. The
// session is opened in the folder whose .claude/skills holds the mod.
//
//   node gaia-mod-driver.mjs <mod folder> '<steps JSON>'
//
// Commands the mod starts run for real. The steps, and what each prints:
// - {"measure": [<rate limit>...], "session": "<id>"}: the number of write
//   commands it started, then what the hook returned.
//   `changed` names what Claude Code says moved, the cost when left out.
// - {"reported": [<rate limit>...]}: an answer brought these figures, and their
//   measurement has not come yet. Nothing.
// - {"command": ["argv", ...]}: runs between two other steps. Nothing.
// - {"now": "<ISO time>"}: stops the mod's clock at that time. Nothing.
// - {"elapse": <milliseconds>}: moves the mod's clock forward, and then runs each
//   of its timers once, as after a computer's sleep. Nothing.
// - {"prompt": "<origin>", "name": "<plugin>", "input": {...}}: a prompt enters.
//   What the mod adds to it for Claude, or `-`. With `"drop": "<reason>"` beside
//   it, the prompt is refused after the mod's hook saw it, and `-` is printed.
//   The steps under `"meanwhile"` run while it is being checked, and print first.
// - {"tool":"<name>", "input": {...}, "parallel": <count>}: a tool call ends, or
//   that many end together. What the mod adds to each result for Claude, or `-`.
// - {"shell": "<command>"}: a Bash call with that command starts. Nothing.
// - {"session": "<id>"} beside no other key: the session's id from now on. Nothing.
// - {"timers": true}: how many timers the mod has running.
// - {"answer": "<answer>", "input": {...}}: Claude calls the mod's answer tool,
//   which has to be registered. Its result.
// - {"limits": "<arguments>", "origin": "<origin>"}: the /gaia-limits command, by
//   the person in a terminal when no origin is given. Its text.
// - {"sent": true}: what the mod sent since the last such step, or `-`. A row
//   the person does not see starts with `hidden:`, and what the mod adds to its
//   own prompt with `note:`.
// - {"event": "<name>", "input": {...}, "surfaces": [...]}: the number of
//   commands the mod started. Left out, the surfaces stay as they were.
// - {"draw": {"surface": "<name>", "hasSurvey": <bool>}}: `engine` when the mod
//   leaves the row to Claude Code, else each box's layout, then what it holds:
//   texts, colored ones as `color(text)`, bold ones as `*text*`, buttons in
//   brackets, and an empty box as its color and width.
// - {"press": "<button key>"}: presses the button as it was last drawn, and
//   prints every command the mod ran so far.
// - {"start": "<session status>"}: the waiting command starts, with the session
//   in that status. Nothing.
// - {"hold": "<argument>"}: a command given that argument ends only at the next
//   {"release": true}; with `submit`, a sent prompt is taken only then. Nothing.
// - {"redraws": true}: how often the mod asked for a redraw since the last such
//   step.
// - {"fail": "<call>"}: that engine call (`append`, `info`, `invalidate` or
//   `submit`) fails from now on. Nothing.
// - {"refuse": true}: the waiting command is refused. What the mod told the
//   person.
import {spawnSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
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
let rateLimits = [];
let writeCount = 0;
let processCount = 0;
let redrawCount = 0;
let surfaces = [];
let status = 'idle';
const ranCommands = [];
const pressHandlers = new Map();
let startCommand = () => {};
let refuseCommand = () => {};
const toasts = [];
let elapsedMilliseconds = 0;
const realNow = Date.now;

let stoppedAt;

Date.now = () => (stoppedAt ?? realNow()) + elapsedMilliseconds;

const timers = new Set();
const sentPrompts = [];
const registeredTools = new Set();

let heldArgument = '';
let releaseCommands = () => {};
const failingCalls = new Set();

const run = async ([command, ...args], {cwd, timeoutMs} = {}) => {
  processCount += 1;
  if (args.includes('write')) writeCount += 1;
  if (args.includes(heldArgument)) {
    await new Promise((resolve) => {
      releaseCommands = resolve;
    });
  }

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
  clock: {
    every: (milliseconds, tick) => {
      const timer = {cancel: () => timers.delete(timer), tick};

      timers.add(timer);

      return timer;
    },
    now: async () => Date.now(),
  },
  command: {
    register: async () => {},
    run: ({command}) => {
      ranCommands.push(command);

      return new Promise((resolve, reject) => {
        startCommand = resolve;
        refuseCommand = reject;
      });
    },
  },
  fs: {
    list: async (directory) =>
      readdirSync(directory).map((name) => ({kind: 'file', name})),
    read: async (file) => readFileSync(file, 'utf8'),
  },
  plugin: {
    name: JSON.parse(
      readFileSync(path.join(folder, '.claude-plugin/plugin.json'), 'utf8')
    ).name,
    root: folder,
  },
  process: {run},
  prompt: {
    submit: async ({text}) => {
      if (failingCalls.has('submit')) return {drop: 'refused'};

      if (heldArgument === 'submit') {
        await new Promise((resolve) => {
          releaseCommands = resolve;
        });
      }

      // Claude Code runs the mod's hook on the mod's own prompts too.
      const {context} = await hooks.get('prompt.submit')(
        engine,
        Object.freeze({
          origin: {kind: 'plugin', name: engine.plugin.name},
          text,
          wait: false,
        }),
        async (event) => event
      );

      sentPrompts.push([text, ...(context ?? [])].join('\nnote: '));

      return {text};
    },
  },
  session: {
    cwd: async () => folder,
    id: async () => sessionId,
    info: async () => {
      if (failingCalls.has('info')) throw new Error('no answer');

      return {state: {status}};
    },
    root: async () => path.resolve(folder, '../../..'),
    append: async ({message}) => {
      if (failingCalls.has('append')) return {deny: 'refused'};

      sentPrompts.push(`hidden: ${message.content[0].text}`);

      return {message};
    },
    surfaces: async () => surfaces,
    usage: async () => ({rateLimits}),
  },
  tool: {
    register: async ({name}) => registeredTools.add(name),
  },
  ui: {
    invalidate: () => {
      if (failingCalls.has('invalidate')) throw new Error('refused');

      redrawCount += 1;
    },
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

const describeDrawing = (drawing) => {
  if (typeof drawing === 'string') return drawing;

  const {children, element, props} = drawing;

  if (element === 'Button') return `[${props.label}]`;

  if (element === 'Text') {
    const text = children.map((child) => describeDrawing(child)).join('');

    const shown = props?.bold ? `*${text}*` : text;

    return props?.color ? `${props.color}(${shown})` : shown;
  }

  if (children.length === 0) return `${props.backgroundColor} ${props.width}`;

  return [
    props.flexWrap ?? props.flexDirection,
    ...children.map((child) => describeDrawing(child)),
  ].join(' | ');
};

const keepPressHandlers = ({children = [], props}) => {
  if (props?.onPress) pressHandlers.set(props.key, props.onPress);
  for (const child of children) keepPressHandlers(child);
};

const describeNotes = (notes) => `${notes?.join('\n') ?? '-'}\n`;

const draw = ({surface, ...props}) =>
  hooks.get('ui.render')(
    engine,
    Object.freeze({props, surface}),
    () => 'engine'
  );

const hooks = new Map();

// A hook comes with or without a matcher. One with a matcher is kept under the
// event and its command, or its tools joined with `|`.
register((event, ...rest) => {
  const {command, tool} = rest.length > 1 ? rest[0] : {};

  hooks.set(
    [event, command ?? [tool].flat().join('|')].filter(Boolean).join(' '),
    rest.at(-1)
  );
});

const runStep = async (step) => {
  if (step.command) {
    const child = spawnSync(step.command[0], step.command.slice(1));

    if (child.status !== 0) throw new Error(`step failed: ${step.command}`);
  } else if (step.reported) {
    rateLimits = step.reported;
  } else if (step.hold) {
    heldArgument = step.hold;
  } else if (step.release) {
    releaseCommands();
    await settle();
  } else if (step.redraws) {
    process.stdout.write(`redraws: ${redrawCount}\n`);
    redrawCount = 0;
  } else if (step.fail) {
    failingCalls.add(step.fail);
  } else if (step.elapse) {
    elapsedMilliseconds += step.elapse;
    await Promise.all([...timers].map(({tick}) => tick()));
  } else if (step.now) {
    stoppedAt = Date.parse(step.now);
    elapsedMilliseconds = 0;
  } else if (step.prompt) {
    const entered = await hooks.get('prompt.submit')(
      engine,
      Object.freeze({
        text: 'text',
        wait: false,
        ...step.input,
        origin: {kind: step.prompt, name: step.name},
      }),
      async (event) => {
        for (const other of step.meanwhile ?? []) await runStep(other);

        return step.drop ? {drop: step.drop} : event;
      }
    );

    process.stdout.write(describeNotes(entered.context));
  } else if (step.tool) {
    const results = await Promise.all(
      Array.from({length: step.parallel ?? 1}, () =>
        hooks.get('tool.call')(
          engine,
          Object.freeze({tool: step.tool, ...step.input}),
          async () => ({result: 'done'})
        )
      )
    );

    for (const result of results) {
      process.stdout.write(describeNotes(result.context));
    }
  } else if (step.shell) {
    await hooks.get('tool.call Bash|Monitor')(
      engine,
      Object.freeze({command: step.shell, tool: 'Bash'}),
      async () => ({result: 'done'})
    );
    await settle();
  } else if (step.timers) {
    process.stdout.write(`timers: ${timers.size}\n`);
  } else if (step.answer) {
    const [name] = registeredTools;
    const {result} = await hooks.get(`tool.call mcp__gaia-mod__${name}`)(
      engine,
      Object.freeze({answer: step.answer, ...step.input})
    );

    process.stdout.write(`${result}\n`);
  } else if (step.limits !== undefined) {
    const {text} = await hooks.get('command.run gaia-limits')(
      engine,
      Object.freeze({
        args: step.limits,
        origin: {kind: step.origin ?? 'composer'},
      })
    );

    process.stdout.write(`${text}\n`);
  } else if (step.sent) {
    await settle();
    process.stdout.write(`${sentPrompts.splice(0).join('\n') || '-'}\n`);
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
    const row = draw(step.draw);

    keepPressHandlers(row);
    process.stdout.write(`${describeDrawing(row)}\n`);
  } else if (step.press) {
    pressHandlers.get(step.press)();
    await settle();
    process.stdout.write(`${ranCommands.join(' ')}\n`);
  } else if (step.start) {
    status = step.start;
    startCommand();
    await settle();
  } else if (step.refuse) {
    refuseCommand(new Error('refused'));
    await settle();
    process.stdout.write(`${toasts.join(' ')}\n`);
  } else if (step.measure === undefined) {
    sessionId = step.session;
  } else {
    sessionId = step.session;
    rateLimits = step.measure;
    writeCount = 0;
    const event = Object.freeze({
      changed: step.changed ?? ['cost'],
      rateLimits,
    });
    const result = await hooks.get('session.measure')(
      engine,
      event,
      async ({changed}) => ({changed})
    );

    process.stdout.write(`${writeCount} ${JSON.stringify(result)}\n`);
  }
};

for (const step of JSON.parse(stepsText)) await runStep(step);
