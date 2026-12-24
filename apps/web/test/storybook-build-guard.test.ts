import type {Page} from '@playwright/test';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {loadStory} from '../.playwright/storybook';
import {
  acquireStorybookLock,
  describeHeldLock,
  storybookSteps,
} from '../.playwright/storybook-lock';
import type {StorybookLock} from '../.playwright/storybook-lock';
import {findFreePort} from '../.playwright/worker-server';
import {
  findRunInProgressMessage,
  STORYBOOK_SERVER_MARKER,
} from '../dev-ports-reuse';

// Every Storybook spec loads its stories through loadStory, so it must refuse
// a missing build by naming the build command. Without the check a spec
// navigates to the empty story server and times out with no cause named, which
// reads as a flake under load.

const MISSING_BUILD_MESSAGE = /run `pnpm build-storybook` first/;

const readScripts = (): Record<string, string> =>
  (
    JSON.parse(
      fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    ) as {scripts: Record<string, string>}
  ).scripts;

const startStorybookServer = (port: number, ...runnerArguments: string[]) =>
  spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '.playwright/storybook-server.ts',
      String(port),
      ...runnerArguments,
    ],
    {cwd: path.resolve(import.meta.dirname, '..'), stdio: 'ignore'}
  );

const createPageStub = () => {
  const goto = vi.fn();
  const page = {goto, route: vi.fn()} as unknown as Page;

  return {goto, page};
};

const hideStorybookBuild = () => {
  const realExistsSync = fs.existsSync;

  vi.spyOn(fs, 'existsSync').mockImplementation((candidate) =>
    String(candidate).endsWith('storybook-static/index.json') ?
      false
    : realExistsSync(candidate)
  );
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Storybook build guard', () => {
  test('loadStory refuses a missing build before navigating', async () => {
    hideStorybookBuild();
    const {goto, page} = createPageStub();

    await expect(
      loadStory(page, 'components-themeswitch--default', 'light')
    ).rejects.toThrow(MISSING_BUILD_MESSAGE);
    expect(goto).not.toHaveBeenCalled();
  });

  test.each([
    ['pw', /storybook-run\.ts test$/],
    ['pw-ui', /storybook-run\.ts test --ui$/],
    ['build-storybook', /storybook-run\.ts build$/],
  ])('pnpm %s runs under the checkout’s lock', (name, command) => {
    const scripts = readScripts();

    expect(scripts[name]).toMatch(command);
  });

  test('a run builds Storybook before Playwright, keeping its arguments', () => {
    expect(storybookSteps('test', ['--ui'])).toStrictEqual([
      ['build-storybook'],
      ['exec', 'playwright', 'test', '--ui'],
    ]);
  });
});

const createLockDirectory = () =>
  fs.mkdtempSync(path.join(os.tmpdir(), 'gaia-lock-'));

const spawnSleeper = () =>
  spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);

const releaseLock = (lock: StorybookLock) => {
  if (lock.kind === 'acquired') lock.release();
};

// Real processes hold the lock, so the start-time and liveness reads run.
describe('the lock one checkout’s builds and runs share', () => {
  const sleepers: ReturnType<typeof spawnSleeper>[] = [];

  const startHolder = () => {
    const sleeper = spawnSleeper();
    sleepers.push(sleeper);

    return sleeper.pid!;
  };

  afterEach(() => {
    for (const sleeper of sleepers.splice(0)) sleeper.kill('SIGKILL');
  });

  test('refuses a second holder until the first releases', async () => {
    const directory = createLockDirectory();
    const [firstPid, secondPid] = [startHolder(), startHolder()];
    const first = await acquireStorybookLock(directory, firstPid);

    await expect(
      acquireStorybookLock(directory, secondPid)
    ).resolves.toStrictEqual({holderPid: firstPid, kind: 'held'});

    releaseLock(first);

    await expect(
      acquireStorybookLock(directory, secondPid)
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  test('a killed holder blocks nothing', async () => {
    const directory = createLockDirectory();
    await acquireStorybookLock(directory, startHolder());
    const [killed] = sleepers;
    const exited = once(killed, 'exit');
    killed.kill('SIGKILL');
    await exited;

    await expect(
      acquireStorybookLock(directory, startHolder())
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  test('a PID that now names another process blocks nothing', async () => {
    const directory = createLockDirectory();
    const reusedPid = startHolder();
    fs.writeFileSync(
      path.join(directory, String(reusedPid)),
      'Thu Jan  1 00:00:00 1970'
    );

    await expect(
      acquireStorybookLock(directory, startHolder())
    ).resolves.toMatchObject({kind: 'acquired'});
  });

  test('lets exactly one of two that start together run', async () => {
    const directory = createLockDirectory();
    const results = await Promise.all([
      acquireStorybookLock(directory, startHolder()),
      acquireStorybookLock(directory, startHolder()),
    ]);

    expect(
      results.map(({kind}) => kind).toSorted((a, b) => a.localeCompare(b))
    ).toStrictEqual(['acquired', 'held']);
  });

  test('a refused run is told what holds the lock and what to do', () => {
    expect(describeHeldLock(4321)).toMatch(
      /run is in progress .*\(PID 4321\).*Wait for that run to end.*ask the user before stopping PID 4321/
    );
  });
});

// A real listener, so the guard's HTTP read is exercised; only ownership is
// stubbed, which `dev-ports.test.ts` covers.
const listenWith = async (
  body: string
): Promise<{port: number; server: http.Server}> => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200).end(body);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });

  return {port: (server.address() as AddressInfo).port, server};
};

describe('a second run while one is serving the build', () => {
  test.each([
    [
      'this tree’s Playwright server',
      {kind: 'own', pid: 7},
      STORYBOOK_SERVER_MARKER,
      true,
    ],
    [
      'this tree’s `pnpm storybook`',
      {kind: 'own', pid: 7},
      '<!doctype html>',
      false,
    ],
    [
      'another tree’s server',
      {kind: 'foreign', ownerPath: '/other', pid: 7},
      STORYBOOK_SERVER_MARKER,
      false,
    ],
    [
      'an owner it cannot tell',
      {kind: 'unknown'},
      STORYBOOK_SERVER_MARKER,
      false,
    ],
  ] as const)('%s', async (_label, owner, body, isRefused) => {
    const {port, server} = await listenWith(body);

    try {
      const message = await findRunInProgressMessage({
        port,
        probe: () => owner,
        treeRoot: '/tree',
      });

      expect(message?.includes('run is in progress') ?? false).toBe(isRefused);
    } finally {
      server.close();
    }
  });
});

// The server and the guard must agree on the readiness answer, so the real
// server is run here: a stub still passes if the server stops sending the marker.
test('the guard recognizes the real Storybook server', async () => {
  const port = await findFreePort();
  const child = startStorybookServer(port);

  try {
    await vi.waitFor(
      async () => {
        const message = await findRunInProgressMessage({
          port,
          probe: () => ({kind: 'own', pid: 7}),
          treeRoot: '/tree',
        });

        expect(message).toContain('run is in progress');
      },
      {interval: 100, timeout: 10_000}
    );
  } finally {
    child.kill();
  }
}, 15_000);

// A killed run cannot stop its own server, and a leftover one refuses the next.
test('the Storybook server exits once the run that started it is gone', async () => {
  const port = await findFreePort();
  const runner = spawnSleeper();
  const server = startStorybookServer(port, String(runner.pid));
  const exited = once(server, 'exit');

  try {
    await vi.waitFor(
      async () => {
        await fetch(`http://127.0.0.1:${port}/__ready`);
      },
      {interval: 100, timeout: 10_000}
    );
    runner.kill('SIGKILL');

    await expect(exited).resolves.toStrictEqual([0, null]);
  } finally {
    runner.kill('SIGKILL');
    server.kill();
  }
}, 15_000);

// Only Playwright passes the server a PID to watch: one started by hand, and
// `pnpm storybook`, must stay up until someone stops them.
test('a server given no runner, and `pnpm storybook`, never stop themselves', async () => {
  const scripts = readScripts();

  expect(scripts.storybook).not.toMatch(/storybook-(server|run)/);

  const port = await findFreePort();
  const server = startStorybookServer(port);

  const isUp = async () => {
    const response = await fetch(`http://127.0.0.1:${port}/__ready`);

    return response.ok;
  };

  try {
    await vi.waitFor(isUp, {interval: 100, timeout: 10_000});
    // Past several of the watch's intervals.
    await delay(1500);

    await expect(isUp()).resolves.toBe(true);
  } finally {
    server.kill();
  }
}, 15_000);
