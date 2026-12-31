import type {Page} from '@playwright/test';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {loadStory} from '../.playwright/storybook';
import {needsStorybookBuild} from '../.playwright/storybook-selection';
import {findFreePort} from '../.playwright/worker-server';
import {PORT_FILE_NAME, requireDevPorts} from '../dev-ports';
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

const packageDirectory = path.resolve(import.meta.dirname, '..');

const startStorybookServer = (port: number) => {
  const server = spawn(
    process.execPath,
    ['--import', 'tsx', '.playwright/storybook-server.ts', String(port)],
    {cwd: packageDirectory, stdio: 'ignore'}
  );
  onTestFinished(() => {
    server.kill();
  });
};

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
  vi.unstubAllEnvs();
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
});

// A real listener, so the guard's HTTP read is exercised; only ownership is
// stubbed, which `dev-ports.test.ts` covers.
const listenWith = async (body: string, port = 0): Promise<number> => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200).end(body);
  });
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', resolve);
  });
  onTestFinished(() => {
    server.close();
  });

  return (server.address() as AddressInfo).port;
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
      true,
    ],
  ] as const)('%s', async (_label, owner, body, isRefused) => {
    const port = await listenWith(body);

    const message = await findRunInProgressMessage({
      port,
      probe: () => owner,
      treeRoot: '/tree',
    });

    expect(message?.includes('run is in progress') ?? false).toBe(isRefused);
  });
});

// The server and the guard must agree on the readiness answer, so the real
// server is run here: a stub still passes if the server stops sending the marker.
test('the guard recognizes the real Storybook server', async () => {
  const port = await findFreePort();
  startStorybookServer(port);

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
}, 15_000);

// The real script in a checkout of its own, so a run in this one is never
// refused. Its steps are stand-ins that log their name and any SIGINT, and end
// once `finish` names them. Asked for a list, Playwright's names its last argument.
// A stopped Vitest run never writes `finish`, so a step also ends on a deadline,
// longer than any test here may take.
const STEP_SCRIPT = String.raw`
const fs = require('node:fs');
const log = (line) => fs.appendFileSync('log', line + '\n');
if (process.argv.includes('--list')) {
  const files = [require('node:path').resolve(process.argv.at(-1))];
  console.log(JSON.stringify({files, projectOptions: []}));
  process.exit(0);
}
process.on('SIGINT', () => log('interrupted'));
log(process.argv[2]);
setTimeout(() => process.exit(1), 60_000);
setInterval(() => {
  if (fs.existsSync('finish-' + process.argv[2])) process.exit(0);
}, 20);
`;

// Holds a shared lock on the lock file, letting go for an instant at a time. It
// runs on a thread of its own, so a stall in the test's event loop cannot keep
// the lock held for longer than a run waits.
const READER_SCRIPT = `
const {DatabaseSync} = require('node:sqlite');
const {parentPort, workerData} = require('node:worker_threads');
const reader = new DatabaseSync(workerData, {timeout: 0});
const interval = setInterval(() => {
  try {
    if (reader.isTransaction) reader.exec('COMMIT');
    reader.exec('BEGIN; SELECT * FROM sqlite_schema;');
  } catch {
    // A run holds the whole lock.
    if (reader.isTransaction) reader.exec('ROLLBACK');
  }
}, 40);
parentPort.once('message', () => {
  clearInterval(interval);
  reader.close();
});
`;

const WAIT = {interval: 50, timeout: 10_000};

const createCheckout = async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gaia-storybook-'));
  const storybookPort = await findFreePort();
  const files = {
    'package.json': '{"type": "module"}',
    'plain.spec.ts': "import './setup';",
    [PORT_FILE_NAME]: `GAIA_PORT_SLOT=1\nDEV_PORT=1\nSTORYBOOK_PORT=${storybookPort}\nSITE_URL=http://localhost:1\n`,
    'setup.ts': "import 'node:fs';",
    'step.cjs': STEP_SCRIPT,
    'storybook-static/index.json': '{}',
    'tsconfig.json': '{"compilerOptions": {"moduleResolution": "bundler"}}',
  };
  fs.mkdirSync(path.join(directory, 'node_modules/.bin'), {recursive: true});
  fs.mkdirSync(path.join(directory, 'storybook-static'));
  fs.symlinkSync(
    path.join(packageDirectory, 'node_modules/typescript'),
    path.join(directory, 'node_modules/typescript')
  );

  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(directory, name), text);
  }

  for (const name of ['playwright', 'storybook']) {
    fs.writeFileSync(
      path.join(directory, 'node_modules/.bin', name),
      `#!/bin/sh\nexec "${process.execPath}" step.cjs ${name} "$@"\n`,
      {mode: 0o755}
    );
  }

  for (const name of [
    '.playwright/storybook-run.ts',
    '.playwright/storybook-selection.ts',
    'dev-ports-reuse.ts',
    'dev-ports.ts',
  ]) {
    fs.cpSync(path.join(packageDirectory, name), path.join(directory, name));
  }

  const start = (mode: 'build' | 'test', ...runArguments: string[]) => {
    // Its own process group, which a terminal's Ctrl-C signals as a whole.
    const run = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(directory, '.playwright/storybook-run.ts'),
        mode,
        ...runArguments,
      ],
      {
        cwd: packageDirectory,
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      }
    );
    let errorOutput = '';
    run.stderr.on('data', (chunk: Buffer) => {
      errorOutput += chunk.toString();
    });
    const ended = once(run, 'close').then(([exitCode]) => ({
      errorOutput,
      exitCode: exitCode as null | number,
    }));
    onTestFinished(() => {
      try {
        process.kill(-run.pid!, 'SIGKILL');
      } catch {
        // Already gone.
      }
    });

    return {ended, run};
  };

  const readLog = () => {
    try {
      return fs.readFileSync(path.join(directory, 'log'), 'utf8').split('\n');
    } catch {
      return [];
    }
  };

  const waitForLog = async (line: string) =>
    vi.waitFor(() => {
      expect(readLog()).toContain(line);
    }, WAIT);

  const finish = (step: string) => {
    fs.writeFileSync(path.join(directory, `finish-${step}`), '');
  };

  onTestFinished(() => {
    fs.rmSync(directory, {force: true, maxRetries: 3, recursive: true});
  });

  const holdFirstLockStage = async () => {
    const cache = path.join(directory, 'node_modules/.cache');
    fs.mkdirSync(cache, {recursive: true});
    const reader = new Worker(READER_SCRIPT, {
      eval: true,
      workerData: path.join(cache, 'gaia-storybook.lock'),
    });
    const exited = once(reader, 'exit');
    onTestFinished(async () => {
      reader.postMessage('stop');
      await exited;
    });
    await once(reader, 'online');
  };

  const hasBuild = () =>
    fs.existsSync(path.join(directory, 'storybook-static'));

  return {
    finish,
    hasBuild,
    holdFirstLockStage,
    readLog,
    start,
    storybookPort,
    waitForLog,
  };
};

describe('one Storybook build or run per checkout', () => {
  test('others are refused from a run’s build to its end', async () => {
    const {finish, readLog, start, waitForLog} = await createCheckout();
    const first = start('test');

    for (const step of ['storybook', 'playwright']) {
      await waitForLog(step);

      const refusals = await Promise.all([
        start('build').ended,
        start('test').ended,
      ]);

      for (const {errorOutput, exitCode} of refusals) {
        expect(exitCode).toBe(75);
        expect(errorOutput).toContain(`(PID ${first.run.pid})`);
      }

      finish(step);
    }

    await expect(first.ended).resolves.toMatchObject({exitCode: 0});
    expect(readLog()).toStrictEqual(['storybook', 'playwright', '']);
    await expect(start('build').ended).resolves.toMatchObject({exitCode: 0});
  }, 30_000);

  // SQLite takes the lock in stages, and a run that is refused holds the first
  // one for a moment, which blocks the run that would have won. A reader holds
  // that stage most of the time here, so the runs need not start in step.
  test('of runs started together one goes on and the others are refused', async () => {
    const {finish, holdFirstLockStage, readLog, start} = await createCheckout();
    await holdFirstLockStage();
    const runs = Array.from({length: 4}, () => start('build'));
    const endings: {errorOutput: string; exitCode: null | number}[] = [];

    for (const {ended} of runs) {
      void ended.then((ending) => endings.push(ending));
    }

    await vi.waitFor(() => {
      expect(endings).toHaveLength(3);
      expect(readLog()).toStrictEqual(['storybook', '']);
    }, WAIT);
    finish('storybook');
    await Promise.all(runs.map(async ({ended}) => ended));

    expect(endings.map(({exitCode}) => exitCode)).toStrictEqual([
      75, 75, 75, 0,
    ]);
    const winner = runs.find(({run}) => run.exitCode === 0)!;

    for (const {errorOutput} of endings.slice(0, 3)) {
      expect(errorOutput).toContain(`(PID ${winner.run.pid})`);
    }
  }, 30_000);

  test('a killed run blocks nothing', async () => {
    const {finish, readLog, start, waitForLog} = await createCheckout();
    const killed = start('build');
    await waitForLog('storybook');
    const exited = once(killed.run, 'exit');
    killed.run.kill('SIGKILL');
    await exited;

    // The step the killed run started is still going, and holds nothing.
    const next = start('build');
    await vi.waitFor(() => {
      expect(readLog()).toStrictEqual(['storybook', 'storybook', '']);
    }, WAIT);
    finish('storybook');

    await expect(next.ended).resolves.toMatchObject({exitCode: 0});
  }, 30_000);

  // Playwright cleans up only after a SIGINT, which Ctrl-C sends to all of a run.
  test.each([
    ['Ctrl-C', 'SIGINT', (pid: number) => -pid],
    ['a SIGTERM to the run alone', 'SIGTERM', (pid: number) => pid],
  ] as const)(
    'after %s the lock holds until the step has cleaned up',
    async (_label, signal, findTarget) => {
      const {finish, readLog, start, waitForLog} = await createCheckout();
      const interrupted = start('test');
      await waitForLog('storybook');
      process.kill(findTarget(interrupted.run.pid!), signal);
      await waitForLog('interrupted');

      await expect(start('build').ended).resolves.toMatchObject({exitCode: 75});

      finish('storybook');

      await expect(interrupted.ended).resolves.toMatchObject({exitCode: 1});
      expect(readLog()).not.toContain('playwright');
    },
    30_000
  );

  // A server with no lock behind it: a run started without the script, or one
  // that was killed.
  test.each(['build', 'test'] as const)(
    'a %s is refused under a serving Storybook server',
    async (mode) => {
      const {readLog, start, storybookPort} = await createCheckout();
      await listenWith(STORYBOOK_SERVER_MARKER, storybookPort);

      const {errorOutput, exitCode} = await start(mode).ended;

      expect(exitCode).toBe(75);
      expect(errorOutput).toContain(`port ${storybookPort}`);
      expect(readLog()).toStrictEqual([]);
    },
    30_000
  );
});

const createSpec = (body: string) =>
  `import {test} from '@playwright/test';\ntest('page', async ({page}) => {\n${body}\n});\n`;

// A Playwright config of an adopter's own: a project for each server, and two
// whose address cannot be told. Its `app.spec.ts` names neither Storybook nor a
// port. `preamble` is code above the config, and `settings` more of its keys.
const createProjects = ({preamble = '', settings = ''} = {}) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gaia-projects-'));
  const {devPort, storybookPort} = requireDevPorts(packageDirectory);
  const files = {
    'app.spec.ts': createSpec("await page.goto('/');"),
    'computed-import.spec.ts': createSpec(
      "const name = 'plain'; await import(`./${name}`);"
    ),
    'computed-require.spec.ts': createSpec("require('./' + 'plain');"),
    'declared-import.spec.ts': createSpec("await import('./declared.mjs');"),
    'declared.d.mts': 'export declare const plain: boolean;',
    'declared.mjs': "export const folder = 'storybook-static';",
    'package.json': '{"type": "module"}',
    'packages/helpers/index.ts': "export const folder = 'storybook-static';",
    'packages/helpers/package.json':
      '{"name": "@acme/helpers", "type": "module", "exports": "./index.ts"}',
    'plain-import.spec.ts': createSpec("await import('./plain');"),
    'plain.ts': 'export const plain = true;',
    'playwright.config.ts': `${preamble}
export default {
  ${settings}
  projects: [
    {name: 'app', use: {baseURL: 'http://localhost:${devPort}'}},
    {name: 'stories', use: {baseURL: 'http://127.0.0.1:${storybookPort}'}},
    {name: 'unset'},
    {name: 'computed', use: {baseURL: async ({}, use) => use('http://localhost:${devPort}')}},
  ],
};`,
    'setup.ts': 'export default () => {};',
    'stories.ts': "export const folder = 'storybook-static';",
    'storybook-require.spec.ts': createSpec("require('./stories');"),
    'workspace-import.spec.ts': createSpec("await import('@acme/helpers');"),
  };

  for (const scope of ['@acme', '@playwright', '../packages/helpers']) {
    fs.mkdirSync(path.join(directory, 'node_modules', scope), {
      recursive: true,
    });
  }
  fs.symlinkSync(
    path.join(packageDirectory, 'node_modules/@playwright/test'),
    path.join(directory, 'node_modules/@playwright/test')
  );
  fs.symlinkSync(
    path.join(directory, 'packages/helpers'),
    path.join(directory, 'node_modules/@acme/helpers')
  );

  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(directory, name), text);
  }
  onTestFinished(() => {
    fs.rmSync(directory, {force: true, recursive: true});
  });

  return path.join(directory, 'playwright.config.ts');
};

describe('building Storybook only for a run that uses it', () => {
  // In CI the Playwright config never asks who is listening on this tree's
  // ports, so a server on one of them cannot fail the listing.
  beforeEach(() => {
    vi.stubEnv('CI', 'true');
  });

  // Playwright reads the real specs, so its own rules pick the tests.
  test.each([
    [['.playwright/e2e/home-a11y.spec.ts'], false],
    [['.playwright/e2e/storybook-focus.spec.ts'], true],
    [['--grep', 'home page has no serious'], false],
    [['--grep', 'checkbox keeps a focus indicator'], true],
    [['--project', 'chromium'], true],
    [['--not-a-playwright-flag', 'home-a11y'], true],
    [['--ui', 'home-a11y'], true],
    [[], true],
  ])(
    '%j: builds %s',
    (playwrightArguments, expected) => {
      expect(needsStorybookBuild(packageDirectory, playwrightArguments)).toBe(
        expected
      );
    },
    30_000
  );

  test.each([
    ['app', 'app.spec', false],
    ['stories', 'app.spec', true],
    ['computed', 'app.spec', true],
    ['unset', 'app.spec', true],
    ['app', 'plain-import.spec', false],
    ['app', 'computed-import.spec', true],
    ['app', 'computed-require.spec', true],
    ['app', 'storybook-require.spec', true],
    ['app', 'workspace-import.spec', true],
    ['app', 'declared-import.spec', true],
  ])(
    'project %s, %s: builds %s',
    (project, spec, expected) => {
      expect(
        needsStorybookBuild(packageDirectory, [
          spec,
          '--config',
          createProjects(),
          '--project',
          project,
        ])
      ).toBe(expected);
    },
    30_000
  );

  // Playwright shows the reporter one file of a setup list, and a line the config
  // prints is all that is left when the reporter cannot tell.
  test.each([
    ['app', {settings: "globalSetup: './setup.ts',"}, false],
    ['app', {settings: "globalSetup: ['./setup.ts', './setup.ts'],"}, true],
    [
      'app',
      {
        settings:
          "// globalSetup: './setup.ts'\n  globalSetup: ['./setup.ts', './setup.ts'],",
      },
      true,
    ],
    [
      'app',
      {
        preamble: "const teardown = './setup.ts';",
        settings: 'globalTeardown: teardown,',
      },
      true,
    ],
    ['unset', {preamble: 'console.log(5173);'}, true],
  ])(
    'project %s with %j: builds %s',
    (project, config, expected) => {
      expect(
        needsStorybookBuild(packageDirectory, [
          'app.spec',
          '--config',
          createProjects(config),
          '--project',
          project,
        ])
      ).toBe(expected);
    },
    30_000
  );

  // A missed Storybook test must not pass on an old build, so none is left.
  test('a run that needs no build takes no build step and leaves no old build', async () => {
    const {finish, hasBuild, readLog, start} = await createCheckout();
    finish('playwright');

    await expect(start('test', 'plain.spec.ts').ended).resolves.toMatchObject({
      exitCode: 0,
    });
    expect(readLog()).toStrictEqual(['playwright', '']);
    expect(hasBuild()).toBe(false);
  }, 30_000);
});
