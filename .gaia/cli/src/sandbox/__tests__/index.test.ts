/**
 * Strategy: tmp git repo per test (apply/record/status resolve repoRoot via
 * `resolveMainWorktreeRoot`, which shells `git`), exercise the verbs against
 * `.claude/settings.local.json` and `.gaia/local/sandbox.json`.
 */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {EXIT_CODES} from '../../exit.js';
import {run} from '../index.js';

type Sandbox = {
  cleanup: () => void;
  root: string;
};

const setupSandbox = (): Sandbox => {
  const root = mkdtempSync(path.join(tmpdir(), 'gaia-sandbox-cli-'));
  execFileSync('git', ['init', '-q'], {cwd: root});

  return {
    cleanup: () => {
      rmSync(root, {force: true, recursive: true});
    },
    root,
  };
};

const captureStdio = (): {
  errors: string[];
  outputs: string[];
  restore: () => void;
} => {
  const outputs: string[] = [];
  const errors: string[] = [];
  const stdoutSpy = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation((chunk: unknown) => {
      outputs.push(typeof chunk === 'string' ? chunk : String(chunk));

      return true;
    });
  const stderrSpy = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation((chunk: unknown) => {
      errors.push(typeof chunk === 'string' ? chunk : String(chunk));

      return true;
    });

  return {
    errors,
    outputs,
    restore: () => {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    },
  };
};

describe('gaia sandbox detect', () => {
  let stdio: ReturnType<typeof captureStdio>;

  beforeEach(() => {
    stdio = captureStdio();
  });

  afterEach(() => {
    stdio.restore();
    vi.restoreAllMocks();
  });

  test.each([
    {
      args: ['detect', '--platform', 'darwin', '--json'],
      capability: 'ready',
      installCommand: undefined,
      name: 'fully-injected darwin input is ready, printed as JSON',
    },
    {
      args: [
        'detect',
        '--platform',
        'linux',
        '--has-bwrap',
        'false',
        '--has-socat',
        'false',
        '--json',
      ],
      capability: 'needs-deps',
      installCommand: 'sudo apt-get install bubblewrap socat',
      name: 'fully-injected linux without deps is needs-deps',
    },
    {
      args: ['detect', '--platform', 'win32', '--json'],
      capability: 'unsupported',
      installCommand: undefined,
      name: 'win32 is unsupported',
    },
  ])('$name', ({args, capability, installCommand}) => {
    const exit = run(args);

    expect(exit).toBe(0);
    const parsed = JSON.parse(stdio.outputs.join('').trim()) as Record<
      string,
      unknown
    >;
    expect(parsed.capability).toBe(capability);
    expect(parsed.installCommand).toBe(installCommand);
  });

  test('--help prints usage and exits 0', () => {
    const exit = run(['detect', '--help']);

    expect(exit).toBe(0);
    expect(stdio.outputs.join('')).toContain('Usage: gaia sandbox detect');
  });
});

describe('gaia sandbox apply', () => {
  let sandbox: Sandbox;
  let stdio: ReturnType<typeof captureStdio>;

  beforeEach(() => {
    stdio = captureStdio();
    sandbox = setupSandbox();
  });

  afterEach(() => {
    stdio.restore();
    sandbox.cleanup();
    vi.restoreAllMocks();
  });

  test('writes settings, preserves unrelated keys, and leaves an enabled marker', () => {
    const settingsPath = path.join(sandbox.root, 'settings.local.json');
    writeFileSync(settingsPath, JSON.stringify({someOtherKey: true}), 'utf8');

    const exit = run(
      [
        'apply',
        '--registry',
        'https://registry.npmjs.org/',
        '--docker-present',
        'true',
        '--settings-path',
        settingsPath,
      ],
      {cwd: sandbox.root}
    );

    expect(exit).toBe(0);

    const written = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      sandbox: {
        enabled: boolean;
        excludedCommands: string[];
        network: {allowedDomains: string[]};
      };
      someOtherKey: boolean;
    };
    expect(written.sandbox.enabled).toBe(true);
    expect(written.sandbox.network.allowedDomains).toEqual([
      'registry.npmjs.org',
    ]);
    expect(written.sandbox.excludedCommands).toContain('docker *');
    expect(written.someOtherKey).toBe(true);

    const markerPath = path.join(
      sandbox.root,
      '.gaia',
      'local',
      'sandbox.json'
    );
    expect(existsSync(markerPath)).toBe(true);
    const marker = JSON.parse(readFileSync(markerPath, 'utf8')) as {
      outcome: string;
    };
    expect(marker.outcome).toBe('enabled');
  });

  test('creates the settings file as {} when absent, then merges into it', () => {
    const settingsPath = path.join(
      sandbox.root,
      'nested',
      'settings.local.json'
    );

    const exit = run(
      [
        'apply',
        '--registry',
        'https://registry.npmjs.org/',
        '--docker-present',
        'false',
        '--settings-path',
        settingsPath,
      ],
      {cwd: sandbox.root}
    );

    expect(exit).toBe(0);
    expect(existsSync(settingsPath)).toBe(true);
  });

  const requiredArguments = [
    'apply',
    '--registry',
    'https://registry.npmjs.org/',
    '--docker-present',
    'false',
  ];
  const defaultSettings = path.join('.claude', 'settings.local.json');

  const makeSubfolder = (): string => {
    const subfolder = path.join(sandbox.root, 'docs', 'setup');
    mkdirSync(subfolder, {recursive: true});

    return subfolder;
  };

  test('run from a subfolder, it turns the sandbox on in the settings at the checkout root', () => {
    const subfolder = makeSubfolder();

    expect(run(requiredArguments, {cwd: subfolder})).toBe(0);

    const written = JSON.parse(
      readFileSync(path.join(sandbox.root, defaultSettings), 'utf8')
    ) as {sandbox: {enabled: boolean}};
    expect(written.sandbox.enabled).toBe(true);
    expect(existsSync(path.join(subfolder, defaultSettings))).toBe(false);
  });

  test('a relative --settings-path is read from the folder the command runs in', () => {
    const subfolder = makeSubfolder();

    const exit = run(
      [...requiredArguments, '--settings-path', 'settings.local.json'],
      {cwd: subfolder}
    );

    expect(exit).toBe(0);
    expect(existsSync(path.join(subfolder, 'settings.local.json'))).toBe(true);
    expect(existsSync(path.join(sandbox.root, defaultSettings))).toBe(false);
  });

  test.each([
    {name: 'the default path', settingsArguments: []},
    {
      name: 'an explicit path',
      settingsArguments: ['--settings-path', defaultSettings],
    },
  ])(
    'outside a git repository, $name is not written',
    ({settingsArguments}) => {
      rmSync(path.join(sandbox.root, '.git'), {force: true, recursive: true});

      const exit = run([...requiredArguments, ...settingsArguments], {
        cwd: sandbox.root,
      });

      expect(exit).toBe(EXIT_CODES.UNKNOWN_SUBCOMMAND);
      expect(stdio.errors.join('')).toContain('not_a_git_repo');
      expect(existsSync(path.join(sandbox.root, '.claude'))).toBe(false);
    }
  );
});

describe('gaia sandbox record + status', () => {
  let sandbox: Sandbox;
  let stdio: ReturnType<typeof captureStdio>;

  beforeEach(() => {
    stdio = captureStdio();
    sandbox = setupSandbox();
  });

  afterEach(() => {
    stdio.restore();
    sandbox.cleanup();
    vi.restoreAllMocks();
  });

  test('status reports resolved:false before any decision', () => {
    const exit = run(['status', '--json'], {cwd: sandbox.root});

    expect(exit).toBe(0);
    const parsed = JSON.parse(stdio.outputs.join('').trim()) as {
      resolved: boolean;
    };
    expect(parsed.resolved).toBe(false);
  });

  test('record declined then status reports it (UAT-012 mechanism), no settings file', () => {
    const recordExit = run(
      ['record', '--outcome', 'declined', '--capability', 'ready'],
      {cwd: sandbox.root}
    );

    expect(recordExit).toBe(0);
    expect(
      existsSync(path.join(sandbox.root, '.claude', 'settings.local.json'))
    ).toBe(false);

    stdio.outputs.length = 0;
    const statusExit = run(['status', '--json'], {cwd: sandbox.root});

    expect(statusExit).toBe(0);
    const parsed = JSON.parse(stdio.outputs.join('').trim()) as {
      capability: string;
      outcome: string;
      resolved: boolean;
    };
    expect(parsed.resolved).toBe(true);
    expect(parsed.outcome).toBe('declined');
    expect(parsed.capability).toBe('ready');
  });
});

describe('gaia sandbox CLI bad input', () => {
  let sandbox: Sandbox;
  let stdio: ReturnType<typeof captureStdio>;

  beforeEach(() => {
    stdio = captureStdio();
    sandbox = setupSandbox();
  });

  afterEach(() => {
    stdio.restore();
    sandbox.cleanup();
    vi.restoreAllMocks();
  });

  test.each([
    {
      args: ['detect', '--platform', 'bogus'],
      exit: EXIT_CODES.INVALID_ARGUMENTS,
      name: 'an invalid --platform value exits non-zero',
      stderr: '--platform must be one of',
    },
    {
      args: ['apply', '--registry', 'https://registry.npmjs.org/'],
      exit: EXIT_CODES.INVALID_ARGUMENTS,
      name: 'missing --docker-present exits non-zero',
      stderr: '--docker-present is required',
    },
    {
      args: ['record', '--outcome', 'bogus', '--capability', 'ready'],
      exit: EXIT_CODES.INVALID_ARGUMENTS,
      name: 'record with an invalid --outcome exits non-zero',
      stderr: '',
    },
    {
      args: ['bogus'],
      exit: EXIT_CODES.UNKNOWN_SUBCOMMAND,
      name: 'an unknown subcommand still exits with the unknown-subcommand code',
      stderr: 'unknown_subcommand',
    },
  ])('$name', ({args, exit, stderr}) => {
    expect(run(args, {cwd: sandbox.root})).toBe(exit);
    expect(stdio.errors.join('')).toContain(stderr);
  });
});
