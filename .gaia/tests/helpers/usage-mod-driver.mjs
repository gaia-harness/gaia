// Runs the usage mod as Claude Code would, without a session: loads its hooks
// module, answers the few engine calls it makes, and plays a list of steps.
//
//   node usage-mod-driver.mjs <mod folder> '<steps JSON>'
//
// A step is {"measure": [<rate limit>...], "session": "<id>"},
// {"command": ["argv", ...]}, which runs between two measurements, or
// {"elapse": <milliseconds>}, which moves the mod's clock forward. Commands the
// mod starts run for real. Stdout is one line per measurement: the number of
// write commands it started, then what the hook returned.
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
let elapsedMilliseconds = 0;
const realNow = Date.now;

Date.now = () => realNow() + elapsedMilliseconds;

const run = async ([command, ...args], {cwd, timeoutMs} = {}) => {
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
  plugin: {root: folder},
  process: {run},
  session: {id: async () => sessionId},
};
const hooks = new Map();

register((event, hook) => hooks.set(event, hook));

for (const step of JSON.parse(stepsText)) {
  if (step.command) {
    const child = spawnSync(step.command[0], step.command.slice(1));

    if (child.status !== 0) throw new Error(`step failed: ${step.command}`);
  } else if (step.elapse) {
    elapsedMilliseconds += step.elapse;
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
