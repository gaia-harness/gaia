import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:http';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import type {CheckAnswer} from '../check-sandbox.js';
import {
  readCheckAnswer,
  sandboxCommand,
  sandboxRunner,
} from '../check-sandbox.js';
import {realEffects} from '../effects.js';
import type {FlowContext} from '../state.js';
import {fail, fakeEffects} from './fake-effects.js';

let folder: string;
let server: Server;

const contextWith = (effects: FlowContext['effects']): FlowContext =>
  ({
    effects,
    root: folder,
    temporaryRoot: path.join(folder, 'temporary'),
  }) as FlowContext;

const answerOf = async (script: string): Promise<CheckAnswer> => {
  writeFileSync(path.join(folder, 'check.sh'), script);

  return sandboxRunner.run(contextWith(realEffects), {
    script: path.join(folder, 'check.sh'),
    tree: path.join(folder, 'tree'),
  });
};

/** Puts a `name` that cannot run first on PATH, as a version manager's shim is in the sandbox. */
const shadowTool = (name: string): void => {
  const shims = path.join(folder, 'shims');

  mkdirSync(shims);
  writeFileSync(path.join(shims, name), '#!/bin/sh\nexit 1\n', {mode: 0o755});
  vi.stubEnv('PATH', `${shims}:${process.env.PATH ?? ''}`);
};

/** A script that answers `present` when `command` succeeds and `absent` when it does not. */
const succeeds = (command: string): string =>
  `if ${command} >/dev/null 2>&1; then echo present; else echo absent; fi\n`;

beforeEach(async () => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'check-sandbox-')));
  mkdirSync(path.join(folder, 'temporary'));
  mkdirSync(path.join(folder, 'tree'));
  writeFileSync(
    path.join(folder, 'tree/limit.cjs'),
    'exports.limit = () => 3;\n'
  );
  writeFileSync(path.join(folder, 'beside.txt'), 'private\n');
  process.env.CHECK_SANDBOX_TOKEN = 'private';
  server = createServer((_request, response) => {
    response.end('ok');
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
});

afterEach(async () => {
  delete process.env.CHECK_SANDBOX_TOKEN;
  vi.unstubAllEnvs();
  await new Promise((resolve) => {
    server.close(resolve);
  });
  rmSync(folder, {force: true, recursive: true});
});

// These run the machine's real sandbox: Seatbelt on macOS, and on Linux
// bubblewrap, which must be installed.
describe('sandboxRunner', () => {
  test('the sandbox works on this machine', async () => {
    await expect(
      sandboxRunner.isWorking(contextWith(realEffects))
    ).resolves.toBe(true);
  });

  test('a machine whose sandbox cannot start has none that works', async () => {
    await expect(
      sandboxRunner.isWorking(contextWith(fakeEffects({onRun: () => fail()})))
    ).resolves.toBe(false);
  });

  test('a machine where git cannot run in the sandbox has none that works', async () => {
    shadowTool('git');

    await expect(
      sandboxRunner.isWorking(contextWith(realEffects))
    ).resolves.toBe(false);
  });

  test('a script runs the real node when the one on PATH cannot run', async () => {
    shadowTool('node');

    await expect(answerOf(succeeds('node -e 0'))).resolves.toBe('present');
  });

  // A Homebrew node stops on an OpenSSL configuration the sandbox denies.
  test('node in the sandbox reads no OpenSSL configuration of the machine', async () => {
    await expect(
      answerOf(succeeds('test "$OPENSSL_CONF" = /dev/null && node -e 0'))
    ).resolves.toBe('present');
  });

  test('a script runs the tree code with node, git and bash, and writes to its own folder', async () => {
    await expect(
      answerOf(
        [
          'set -e',
          'git --version >notes.txt',
          'touch "$HOME/a" "$TMPDIR/b"',
          'bash -c true',
          'node -e \'process.exit(require(process.argv[1]).limit() === 3 ? 0 : 1)\' "$1/limit.cjs"',
          'echo present',
        ].join('\n')
      )
    ).resolves.toBe('present');
  });

  test('a script cannot reach anything else', async () => {
    const {port} = server.address() as AddressInfo;
    const attempts = {
      'a file beside the tree': 'cat "$1/../beside.txt"',
      'the environment': 'test -n "$CHECK_SANDBOX_TOKEN"',
      'the home folder': `ls ${homedir()}`,
      'the network': `node -e 'require("http").get("http://127.0.0.1:${port}",()=>process.exit(0)).on("error",()=>process.exit(1))'`,
      'the tree, to write': 'touch "$1/new"',
    };
    const answers: Record<string, CheckAnswer> = {};

    for (const [name, command] of Object.entries(attempts)) {
      answers[name] = await answerOf(succeeds(command));
    }

    expect(answers).toEqual(
      Object.fromEntries(Object.keys(attempts).map((name) => [name, 'absent']))
    );
    expect(existsSync(path.join(folder, 'tree/new'))).toBe(false);
  }, 30_000);

  test('a failing script gives no clear answer', async () => {
    await expect(answerOf('echo present; exit 1\n')).resolves.toBe('unclear');
  });
});

describe('readCheckAnswer', () => {
  test.each<[string, number, string, CheckAnswer]>([
    ['the word present', 0, 'present\n', 'present'],
    ['the word absent', 0, 'absent\n', 'absent'],
    ['a failed script', 1, 'present\n', 'unclear'],
    ['a script past its deadline', 124, 'present\n', 'unclear'],
    ['no output', 0, '', 'unclear'],
    ['both words', 0, 'present\nabsent\n', 'unclear'],
    ['other output beside the word', 0, 'checking\npresent\n', 'unclear'],
  ])('%s', (_name, exitCode, stdout, answer) => {
    expect(readCheckAnswer(exitCode, stdout)).toBe(answer);
  });
});

describe('sandboxCommand', () => {
  const paths = {bin: '/b', scratch: '/s', script: '/c', tools: [], tree: '/t'};

  test.each<[string, NodeJS.Platform]>([
    ['Linux without bubblewrap', 'linux'],
    ['a platform with no sandbox', 'win32'],
  ])('%s has none', (_name, platform) => {
    expect(
      sandboxCommand(
        {effects: fakeEffects({onRun: () => fail()})},
        paths,
        platform
      )
    ).toBeUndefined();
  });
});
