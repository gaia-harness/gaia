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
  toolAccess,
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

  test('a tool under the home folder reads its own install folder and nothing beside it', async () => {
    const home = path.join(folder, 'home');
    const install = path.join(home, 'tools/git');

    mkdirSync(path.join(install, 'bin'), {recursive: true});
    writeFileSync(path.join(install, 'bin/git'), '#!/bin/sh\n', {mode: 0o755});
    writeFileSync(path.join(install, 'library'), 'library\n');
    writeFileSync(path.join(home, 'private.txt'), 'private\n');
    vi.stubEnv('HOME', home);
    vi.stubEnv('PATH', `${install}/bin:${process.env.PATH ?? ''}`);

    await expect(answerOf(succeeds(`cat ${install}/library`))).resolves.toBe(
      'present'
    );
    await expect(answerOf(succeeds(`cat ${home}/private.txt`))).resolves.toBe(
      'absent'
    );
  });

  // Every path is relative to the home folder. The script always reads the tool
  // program, which shows that the sandbox opened this one.
  test.each<[string, string, string, CheckAnswer]>([
    [
      'its own install folder is readable',
      'tools/git/bin/git',
      'tools/git/library',
      'present',
    ],
    [
      'a file in the home folder is not readable',
      'tools/git/bin/git',
      'private.txt',
      'absent',
    ],
    [
      'a file beside its install folder is not readable',
      'tools/git/bin/git',
      'tools/private.txt',
      'absent',
    ],
    [
      'a program in ~/bin opens no file of the home folder',
      'bin/git',
      'private.txt',
      'absent',
    ],
    [
      'a program in ~/.local/bin opens no file of ~/.local',
      '.local/bin/git',
      '.local/private.txt',
      'absent',
    ],
    [
      'a program in ~/.local/share/bin opens no file of ~/.local/share',
      '.local/share/bin/git',
      '.local/share/private.txt',
      'absent',
    ],
    [
      'a program outside a bin folder opens no file beside its folder',
      'tools/git/git',
      'tools/private.txt',
      'absent',
    ],
  ])('a tool under the home folder: %s', async (_name, tool, file, answer) => {
    const home = path.join(folder, 'home');
    const program = path.join(home, tool);
    const data = path.join(home, file);

    mkdirSync(path.dirname(program), {recursive: true});
    mkdirSync(path.dirname(data), {recursive: true});
    writeFileSync(program, '#!/bin/sh\n', {mode: 0o755});
    writeFileSync(data, 'private\n');
    vi.stubEnv('HOME', home);
    vi.stubEnv('PATH', `${path.dirname(program)}:${process.env.PATH ?? ''}`);

    await expect(answerOf(succeeds(`cat ${program}`))).resolves.toBe('present');
    await expect(answerOf(succeeds(`cat ${data}`))).resolves.toBe(answer);
  });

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

describe('toolAccess', () => {
  const home = '/home/me';

  // A system folder is one of the platform's own list only; under home, a tool
  // brings its install folder unless that folder is shared with other data.
  test.each<[string, NodeJS.Platform, ReturnType<typeof toolAccess>]>([
    ['/usr/local/git/bin/git', 'darwin', {tool: '/usr/local/git/bin/git'}],
    ['/usr/local/git/bin/git', 'linux', {}],
    ['/usr/bin/git', 'darwin', {}],
    [
      '/home/me/.local/git/bin/git',
      'linux',
      {folder: '/home/me/.local/git', tool: '/home/me/.local/git/bin/git'},
    ],
    ['/home/me/bin/git', 'linux', {tool: '/home/me/bin/git'}],
    ['/home/me/.local/bin/git', 'linux', {tool: '/home/me/.local/bin/git'}],
    [
      '/home/me/.local/share/bin/git',
      'linux',
      {tool: '/home/me/.local/share/bin/git'},
    ],
    ['/home/me/tools/git/git', 'linux', {tool: '/home/me/tools/git/git'}],
  ])('%s on %s', (program, platform, access) => {
    expect(toolAccess(program, {home, platform})).toEqual(access);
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
