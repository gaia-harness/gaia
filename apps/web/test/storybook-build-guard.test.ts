import type {Page} from '@playwright/test';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import path from 'node:path';
import {loadStory} from '../.playwright/storybook';
import {
  findRunInProgressMessage,
  STORYBOOK_SERVER_MARKER,
} from '../dev-ports-reuse';

// Every Storybook spec loads its stories through loadStory, so it must refuse
// a missing build by naming the build command. Without the check a spec
// navigates to the empty story server and times out with no cause named, which
// reads as a flake under load.

const MISSING_BUILD_MESSAGE = /run `pnpm build-storybook` first/;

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

  // storybook-static is gitignored, so a fresh worktree has none.
  test.each(['pw', 'pw-ui'])(
    'pnpm %s guards, then builds Storybook, before Playwright runs',
    (name) => {
      const {scripts} = JSON.parse(
        fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')
      ) as {scripts: Record<string, string>};

      expect(scripts[name]).toMatch(
        /storybook-build-guard\.ts && pnpm build-storybook && .*playwright test/
      );
    }
  );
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
  const {port, server: placeholder} = await listenWith('');
  placeholder.close();
  await once(placeholder, 'close');
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '.playwright/storybook-server.ts', String(port)],
    {cwd: path.resolve(import.meta.dirname, '..'), stdio: 'ignore'}
  );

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
