import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  writeBuiltinDescriptor,
  writeFrontendRegistry,
} from '../util/package-fixture.js';
import {saveDeclines} from './declines.js';
import {resolveGroupMembers} from './groups.js';
import {
  classifyBucket,
  classifyKind,
  computeUpdates,
  resolveGroup,
  run,
} from './run.js';
import type {PnpmResult, PnpmRunner} from './run.js';

type Sandbox = {
  cleanup: () => void;
  root: string;
  writePackageJson: (contents: Record<string, unknown>) => void;
};

// minimumReleaseAge: 10080 (7 days). With RELEASE_AGE_NOW at 2026-06-02T00:00Z
// the cooldown cutoff is 2026-05-26T00:00Z: anything published on/before it
// is "aged", anything after is "too young".
const RELEASE_AGE_NOW = (): Date => new Date('2026-06-02T00:00:00.000Z');
const PREVIEW_NOW = (): Date => new Date('2026-06-11T18:00:00.000Z');

const writeWorkspace = (root: string, minutes: number): void => {
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    `minimumReleaseAge: ${minutes}\n`,
    'utf8'
  );
};

const writeWorkspaceWithExcludes = (
  root: string,
  minutes: number,
  excludes: readonly string[]
): void => {
  const entries = excludes.map((entry) => `  - '${entry}'\n`).join('');

  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    `minimumReleaseAge: ${minutes}\nminimumReleaseAgeExclude:\n${entries}`,
    'utf8'
  );
};

const setupSandbox = (): Sandbox => {
  const root = mkdtempSync(path.join(tmpdir(), 'gaia-update-deps-'));
  writeFrontendRegistry(root);
  execFileSync('git', ['init', '-q', '-b', 'main'], {cwd: root});
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: root,
  });
  execFileSync('git', ['config', 'user.name', 'Test'], {cwd: root});
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], {cwd: root});

  return {
    cleanup: () => {
      rmSync(root, {force: true, recursive: true});
    },
    root,
    writePackageJson: (contents) => {
      writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify(contents, null, 2),
        'utf8'
      );
    },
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

type FakeOutdated = Record<
  string,
  {current: string; dependencyType?: string; latest: string; wanted: string}
>;

/**
 * Map from package name to its `version -> ISO publish time` table, used to
 * fake `pnpm view <name> time --json`. Use `null` to simulate a registry
 * failure (the release-age cooldown then records the package as unresolved).
 */
type FakeViewTimes = Record<string, null | Record<string, string>>;

/**
 * Map from package name to its latest version, used to fake `pnpm view <name> version`.
 * Use `null` to simulate a registry failure (package not found / network error).
 */
type FakeViewVersions = Record<string, null | string>;

// pnpm outdated exits 1 when packages are outdated; mirror that.
const handleOutdated = (
  args: readonly string[],
  fakeOutdated: FakeOutdated
): PnpmResult | undefined => {
  if (args[0] !== 'outdated' || !args.includes('--json')) return undefined;

  return {
    status: Object.keys(fakeOutdated).length === 0 ? 0 : 1,
    stderr: '',
    stdout: JSON.stringify(fakeOutdated),
  };
};

// pnpm view <name> versions --json; used by the ESLint cap and the config
// version-hold cap. `eslint` falls back to the `eslintVersions` arg.
const handleViewVersions = (
  args: readonly string[],
  eslintVersions: readonly string[] | undefined,
  fakeVersionLists: Record<string, readonly string[]> | undefined
): PnpmResult | undefined => {
  if (args[0] !== 'view' || args[2] !== 'versions') return undefined;

  const pkgName = args[1];
  if (pkgName === undefined) return undefined;

  const list =
    fakeVersionLists?.[pkgName] ??
    (pkgName === 'eslint' ? eslintVersions : undefined) ??
    [];

  return {status: 0, stderr: '', stdout: JSON.stringify(list)};
};

// pnpm view <name> time --json; used by the release-age cooldown.
const handleViewTime = (
  args: readonly string[],
  fakeViewTimes: FakeViewTimes | undefined
): PnpmResult | undefined => {
  if (args[0] !== 'view' || args[2] !== 'time' || args[3] !== '--json') {
    return undefined;
  }

  const pkgName = args[1];
  if (pkgName === undefined) return undefined;

  const times = fakeViewTimes?.[pkgName];

  if (times === null) {
    return {status: 1, stderr: `E404 Not found: ${pkgName}`, stdout: ''};
  }

  return times === undefined ? undefined : (
      {status: 0, stderr: '', stdout: JSON.stringify(times)}
    );
};

// pnpm view <name> version; used to fetch latest for sibling expansion.
const handleViewVersion = (
  args: readonly string[],
  fakeViewVersions: FakeViewVersions | undefined
): PnpmResult | undefined => {
  if (args[0] !== 'view' || args[2] !== 'version' || args.length !== 3) {
    return undefined;
  }

  const pkgName = args[1];
  if (pkgName === undefined) return undefined;

  const resolved = fakeViewVersions?.[pkgName];

  if (resolved === null) {
    return {status: 1, stderr: `E404 Not found: ${pkgName}`, stdout: ''};
  }

  return resolved === undefined ? undefined : (
      {status: 0, stderr: '', stdout: `${resolved}\n`}
    );
};

const makePnpmRunner =
  (
    fakeOutdated: FakeOutdated,
    eslintVersions?: readonly string[],
    fakeViewVersions?: FakeViewVersions,
    fakeViewTimes?: FakeViewTimes,
    fakeVersionLists?: Record<string, readonly string[]>
  ): PnpmRunner =>
  (args) =>
    handleOutdated(args, fakeOutdated) ??
    handleViewVersions(args, eslintVersions, fakeVersionLists) ??
    handleViewTime(args, fakeViewTimes) ??
    handleViewVersion(args, fakeViewVersions) ?? {
      status: 1,
      stderr: `unexpected args: ${args.join(' ')}`,
      stdout: '',
    };

type ClassificationRow = {
  cases: [current: string, latest: string, expected: string][];
  name: string;
};

describe('update-deps run: version classification', () => {
  test.each(
    (
      [
        {
          cases: [
            ['1.2.3', '2.0.0', 'major'],
            ['6.30.0', '7.0.0', 'major'],
          ],
          name: 'classifyKind returns major when leading integer differs',
        },
        {
          cases: [['1.2.3', '1.3.0', 'minor']],
          name: 'classifyKind returns minor when major matches but minor differs',
        },
        {
          cases: [['1.2.3', '1.2.5', 'patch']],
          name: 'classifyKind returns patch when only patch differs',
        },
        {
          cases: [
            ['^1.2.3', '1.3.0', 'minor'],
            ['~1.2.3', '2.0.0', 'major'],
          ],
          name: 'classifyKind handles caret/tilde prefixes on current',
        },
        {
          // Leading integers are compared, so 0 to 0 is the same major.
          cases: [
            ['0.1.0', '0.2.0', 'minor'],
            ['0.1.0', '1.0.0', 'major'],
          ],
          name: 'classifyKind treats 0.x bumps by leading-segment rule',
        },
      ] satisfies ClassificationRow[]
    ).map((row) => [row.name, row] as const)
  )('%s', (_name, {cases}) => {
    for (const [current, latest, expected] of cases) {
      expect(classifyKind(current, latest)).toBe(expected);
    }
  });
});

describe('update-deps run: group resolution', () => {
  test.each(
    (
      [
        {
          expectedGroups: {
            '@react-router/dev': 'react-router',
            '@react-router/express': 'react-router',
            '@react-router/serve': 'react-router',
            'react-router': 'react-router',
          },
          name: 'react-router family maps to react-router group',
        },
        {
          expectedGroups: {'@types/react': 'react', react: 'react'},
          name: '@types/react family maps to react group',
        },
        {
          expectedGroups: {
            '@storybook/addon-essentials': 'storybook',
            '@storybook/react': 'storybook',
            'eslint-plugin-storybook': 'storybook',
          },
          name: '@storybook/* prefix maps to storybook group',
        },
        {
          expectedGroups: {
            eslint: 'eslint',
            'eslint-config-airbnb': 'eslint',
            'eslint-plugin-react': 'eslint',
          },
          name: 'eslint-config-* and eslint-plugin-* map to eslint group',
        },
        {
          expectedGroups: {
            '@fortawesome/fontawesome-svg-core': 'fontawesome',
            '@fortawesome/free-solid-svg-icons': 'fontawesome',
          },
          name: '@fortawesome/* prefix maps to fontawesome group',
        },
        {
          expectedGroups: {lodash: 'singleton:lodash'},
          name: 'unknown package falls back to singleton:<name>',
        },
        {
          // The prettier group's exact names must beat the eslint group's
          // eslint-config-* and eslint-plugin-* prefixes.
          expectedGroups: {
            'eslint-config-prettier': 'prettier',
            'eslint-plugin-prettier': 'prettier',
          },
          name: 'eslint-config-prettier wins for prettier group (more specific)',
        },
        {
          // msw-storybook-addon couples to both storybook and msw; storybook is
          // the more specific addon scope.
          expectedGroups: {'msw-storybook-addon': 'storybook'},
          name: 'msw-storybook-addon prefers storybook group over msw',
        },
        {
          // A compiler bump and an ambient Node type-definition bump have separate
          // migration guides and separate blast radius, so a hold on one must never
          // stall the other.
          expectedGroups: {
            '@types/node': 'singleton:@types/node',
            typescript: 'singleton:typescript',
          },
          name: 'typescript and @types/node are independent singletons',
        },
      ] satisfies {expectedGroups: Record<string, string>; name: string}[]
    ).map((row) => [row.name, row] as const)
  )('%s', (_name, {expectedGroups}) => {
    for (const [packageName, group] of Object.entries(expectedGroups)) {
      expect(resolveGroup(packageName)).toBe(group);
    }
  });
});

const heldVite = (
  latest: string
): {current: string; latest: string; name: string; reason: string} => ({
  current: '8.0.16',
  latest,
  name: 'vite',
  reason: 'held',
});

type ConfigHoldCase = {
  ceiling: string;
  dependencies: Record<string, string>;
  expectedSkipped: ReturnType<typeof heldVite>[];
  expectedTotalCount: number;
  expectedWaveA: {kind: string; latest: string; name: string}[];
  name: string;
  outdated: FakeOutdated;
  versionLists: Record<string, readonly string[]> | undefined;
};

describe('update-deps run: computeUpdates', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = setupSandbox();
  });

  afterEach(() => {
    sandbox.cleanup();
  });

  test('all minor/patch land in wave_a as singletons by default', () => {
    sandbox.writePackageJson({
      dependencies: {
        bar: '~4.5.0',
        foo: '^1.2.3',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner({
        bar: {current: '4.5.0', latest: '4.5.1', wanted: '4.5.1'},
        foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
      }),
    });

    expect(result.wave_b).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.wave_a).toHaveLength(2);
    const foo = result.wave_a.find((entry) => entry.name === 'foo');
    expect(foo).toBeDefined();
    expect(foo?.group).toBe('singleton:foo');
    expect(foo?.kind).toBe('minor');
    expect(foo?.is_pinned).toBe(false);
    const bar = result.wave_a.find((entry) => entry.name === 'bar');
    expect(bar?.kind).toBe('patch');
  });

  test('pinned package (no caret/tilde) reports is_pinned=true', () => {
    sandbox.writePackageJson({
      dependencies: {
        foo: '1.2.3',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner({
        foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
      }),
    });

    const foo = result.wave_a.find((entry) => entry.name === 'foo');
    expect(foo?.is_pinned).toBe(true);
  });

  test('any major bump in a group lands in wave_b with all members from outdated', () => {
    sandbox.writePackageJson({
      dependencies: {
        '@react-router/serve': '^6.30.0',
        'react-router': '^6.30.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner({
        '@react-router/serve': {
          current: '6.30.0',
          latest: '7.0.0',
          wanted: '6.30.0',
        },
        'react-router': {current: '6.30.0', latest: '7.0.0', wanted: '6.30.0'},
      }),
    });

    expect(result.wave_a).toEqual([]);
    expect(result.wave_b).toHaveLength(1);
    expect(result.wave_b[0]?.group).toBe('react-router');
    expect(result.wave_b[0]?.packages).toHaveLength(2);
  });

  test('mixed wave: a major-bumped group is wave_b; unrelated patch is wave_a', () => {
    sandbox.writePackageJson({
      dependencies: {
        foo: '^1.2.3',
        react: '^18.0.0',
        'react-dom': '^18.0.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner({
        foo: {current: '1.2.3', latest: '1.2.5', wanted: '1.2.5'},
        react: {current: '18.0.0', latest: '19.0.0', wanted: '18.0.0'},
        'react-dom': {current: '18.0.0', latest: '19.0.0', wanted: '18.0.0'},
      }),
    });

    expect(result.wave_a).toHaveLength(1);
    expect(result.wave_a[0]?.name).toBe('foo');
    expect(result.wave_b).toHaveLength(1);
    expect(result.wave_b[0]?.group).toBe('react');
  });

  test('wave_b group includes a minor-bumped sibling when another sibling is major', () => {
    // Per SKILL Phase 2: when ANY member of a group is outdated/major, all
    // outdated members move together as one Wave B group.
    sandbox.writePackageJson({
      dependencies: {
        react: '^18.0.0',
        'react-dom': '^18.2.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner({
        react: {current: '18.0.0', latest: '19.0.0', wanted: '18.0.0'},
        'react-dom': {current: '18.2.0', latest: '18.3.0', wanted: '18.3.0'},
      }),
    });

    expect(result.wave_a).toEqual([]);
    expect(result.wave_b).toHaveLength(1);
    expect(result.wave_b[0]?.packages).toHaveLength(2);
  });

  test.each(
    [
      {
        // 9.22.0 is the highest 9.x available, so latest is rewritten and the
        // entry lands in wave_a.
        eslintVersions: ['9.18.0', '9.19.0', '9.21.0', '9.22.0', '10.0.0'],
        expectedWaveA: [{kind: 'minor', latest: '9.22.0'}],
        installed: '9.20.0',
        name: 'eslint cap: latest 10.x rewritten to highest 9.x available',
      },
      {
        eslintVersions: ['9.18.0', '9.22.0', '10.0.0'],
        expectedWaveA: [],
        installed: '9.22.0',
        name: 'eslint cap: already on highest 9.x → entry dropped entirely',
      },
    ].map((row) => [row.name, row] as const)
  )('%s', (_name, {eslintVersions, expectedWaveA, installed}) => {
    sandbox.writePackageJson({dependencies: {eslint: `^${installed}`}});

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {eslint: {current: installed, latest: '10.0.0', wanted: installed}},
        eslintVersions
      ),
    });

    expect(result.wave_a.map(({kind, latest}) => ({kind, latest}))).toEqual(
      expectedWaveA
    );
    expect(result.wave_b).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  test.each(
    (
      [
        {
          // vite is held at the 8.0 line; latest 8.1.0 is above it and the highest
          // 8.0.x (8.0.16) equals the installed version, so it is dropped and held
          // at current.
          ceiling: '8.0',
          dependencies: {vite: '8.0.16'},
          expectedSkipped: [heldVite('8.1.0')],
          expectedTotalCount: 0,
          expectedWaveA: [],
          name: 'config hold: held package with no in-ceiling upgrade is dropped as held',
          outdated: {
            vite: {current: '8.0.16', latest: '8.1.0', wanted: '8.1.0'},
          },
          versionLists: {vite: ['8.0.15', '8.0.16', '8.1.0', '8.1.2']},
        },
        {
          // Held at 8.0; an 8.0.17 patch exists above the installed 8.0.16, so it
          // is offered at 8.0.17, never the 8.1.x line.
          ceiling: '8.0',
          dependencies: {vite: '8.0.16'},
          expectedSkipped: [],
          expectedTotalCount: 1,
          expectedWaveA: [{kind: 'patch', latest: '8.0.17', name: 'vite'}],
          name: 'config hold: an in-ceiling patch above current is offered, capped',
          outdated: {
            vite: {current: '8.0.16', latest: '8.1.0', wanted: '8.1.0'},
          },
          versionLists: {vite: ['8.0.16', '8.0.17', '8.1.0']},
        },
        {
          // Held at 8.0 but latest 8.0.17 is already on the line, so it is offered
          // normally with no version-list lookup.
          ceiling: '8.0',
          dependencies: {vite: '8.0.16'},
          expectedSkipped: [],
          expectedTotalCount: 1,
          expectedWaveA: [{kind: 'patch', latest: '8.0.17', name: 'vite'}],
          name: 'config hold: latest already on the ceiling line passes through',
          outdated: {
            vite: {current: '8.0.16', latest: '8.0.17', wanted: '8.0.17'},
          },
          versionLists: undefined,
        },
        {
          // Ceiling "8.0.16" pins all three segments, so nothing above 8.0.16
          // matches and the package is frozen (dropped as held) even against an
          // 8.0.17 patch.
          ceiling: '8.0.16',
          dependencies: {vite: '8.0.16'},
          expectedSkipped: [heldVite('8.0.17')],
          expectedTotalCount: 0,
          expectedWaveA: [],
          name: 'config hold: an exact-version ceiling freezes the package',
          outdated: {
            vite: {current: '8.0.16', latest: '8.0.17', wanted: '8.0.17'},
          },
          versionLists: {vite: ['8.0.16', '8.0.17']},
        },
        {
          // Ceiling "7" matches no published version, so vite is dropped rather
          // than jumping above the ceiling to 8.1.0.
          ceiling: '7',
          dependencies: {vite: '8.0.16'},
          expectedSkipped: [heldVite('8.1.0')],
          expectedTotalCount: 0,
          expectedWaveA: [],
          name: 'config hold: an unsatisfiable ceiling fails closed (held, not bumped)',
          outdated: {
            vite: {current: '8.0.16', latest: '8.1.0', wanted: '8.1.0'},
          },
          versionLists: {vite: ['8.0.16', '8.1.0']},
        },
        {
          ceiling: '8.0',
          dependencies: {foo: '^1.2.3', vite: '8.0.16'},
          expectedSkipped: [heldVite('8.1.0')],
          expectedTotalCount: 1,
          expectedWaveA: [{kind: 'minor', latest: '1.3.0', name: 'foo'}],
          name: 'config hold: an unheld package is untouched',
          outdated: {
            foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
            vite: {current: '8.0.16', latest: '8.1.0', wanted: '8.1.0'},
          },
          versionLists: {vite: ['8.0.16', '8.1.0']},
        },
      ] as ConfigHoldCase[]
    ).map((row) => [row.name, row] as const)
  )(
    '%s',
    (
      _name,
      {
        ceiling,
        dependencies,
        expectedSkipped,
        expectedTotalCount,
        expectedWaveA,
        outdated,
        versionLists,
      }
    ) => {
      sandbox.writePackageJson({
        dependencies,
        gaia: {updateDepsHold: {vite: ceiling}},
      });

      const result = computeUpdates({
        cwd: sandbox.root,
        pnpmRunner: makePnpmRunner(
          outdated,
          undefined,
          undefined,
          undefined,
          versionLists
        ),
      });

      expect(
        result.wave_a.map(({kind, latest, name}) => ({kind, latest, name}))
      ).toEqual(expectedWaveA);
      expect(result.wave_b).toEqual([]);
      expect(result.total_count).toBe(expectedTotalCount);
      expect(result.skipped).toEqual(expectedSkipped);
    }
  );

  test('emits an empty payload when nothing is outdated', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.2.3'}});

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner({}),
    });

    expect(result.wave_a).toEqual([]);
    expect(result.wave_b).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  test('sibling expansion: non-outdated group member included in wave_b when trigger is major', () => {
    // react is outdated (major), react-dom is up-to-date in pnpm outdated
    // but both are in package.json → react-dom must be pulled in via pnpm view
    sandbox.writePackageJson({
      dependencies: {
        react: '^18.0.0',
        'react-dom': '^18.2.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {
          react: {current: '18.0.0', latest: '19.0.0', wanted: '18.0.0'},
        },
        undefined,
        {'react-dom': '19.0.0'}
      ),
    });

    expect(result.wave_a).toEqual([]);
    expect(result.wave_b).toHaveLength(1);
    const group = result.wave_b.at(0);
    expect(group?.group).toBe('react');
    expect(group?.packages).toHaveLength(2);
    const reactPackage = group?.packages.find((p) => p.name === 'react');
    const reactDomPackage = group?.packages.find((p) => p.name === 'react-dom');
    expect(reactPackage?.latest).toBe('19.0.0');
    expect(reactPackage?.kind).toBe('major');
    expect(reactDomPackage?.latest).toBe('19.0.0');
    expect(reactDomPackage?.current).toBe('18.2.0');
    // sibling with equal current/latest gets kind: "patch" as no-op default
    // (react-dom 18.2.0 → 19.0.0 is actually a major, verify that too)
    expect(reactDomPackage?.kind).toBe('major');
    expect(reactDomPackage?.wanted).toBe('19.0.0');
  });

  test('sibling expansion: non-outdated group member included in wave_a when trigger is minor', () => {
    // react-router is minor bump, @react-router/serve is current but present in pkg.json
    sandbox.writePackageJson({
      dependencies: {
        '@react-router/serve': '^7.0.0',
        'react-router': '^7.0.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {
          'react-router': {current: '7.0.0', latest: '7.1.0', wanted: '7.1.0'},
        },
        undefined,
        {'@react-router/serve': '7.1.0'}
      ),
    });

    expect(result.wave_b).toEqual([]);
    expect(result.wave_a).toHaveLength(2);
    const rrd = result.wave_a.find(
      (entry) => entry.name === '@react-router/serve'
    );
    expect(rrd).toBeDefined();
    expect(rrd?.latest).toBe('7.1.0');
    expect(rrd?.current).toBe('7.0.0');
    expect(rrd?.kind).toBe('minor');
    expect(rrd?.group).toBe('react-router');
  });

  test('sibling expansion: up-to-date sibling (current === latest) still included', () => {
    // @react-router/serve is truly up-to-date after fetch; must still be included
    sandbox.writePackageJson({
      dependencies: {
        '@react-router/serve': '^7.1.0',
        'react-router': '^7.1.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {
          'react-router': {current: '7.1.0', latest: '7.2.0', wanted: '7.2.0'},
        },
        undefined,
        {'@react-router/serve': '7.2.0'}
      ),
    });

    expect(result.wave_a).toHaveLength(2);
    const rrd = result.wave_a.find(
      (entry) => entry.name === '@react-router/serve'
    );
    expect(rrd).toBeDefined();
    // current 7.1.0 vs latest 7.2.0 → minor
    expect(rrd?.kind).toBe('minor');
  });

  test('sibling expansion: up-to-date sibling where current === latest gets kind: "patch"', () => {
    // @react-router/serve is exactly on latest after fetch → no-op, kind: "patch"
    sandbox.writePackageJson({
      dependencies: {
        '@react-router/serve': '^7.2.0',
        'react-router': '^7.1.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {
          'react-router': {current: '7.1.0', latest: '7.2.0', wanted: '7.2.0'},
        },
        undefined,
        {'@react-router/serve': '7.2.0'}
      ),
    });

    expect(result.wave_a).toHaveLength(2);
    const rrd = result.wave_a.find(
      (entry) => entry.name === '@react-router/serve'
    );
    expect(rrd).toBeDefined();
    // current 7.2.0 vs latest 7.2.0 → equal, kind: "patch" as no-op default
    expect(rrd?.kind).toBe('patch');
    expect(rrd?.current).toBe('7.2.0');
    expect(rrd?.latest).toBe('7.2.0');
    expect(rrd?.wanted).toBe('7.2.0');
  });

  test('sibling expansion: registry failure adds sibling to skipped with registry-unresolved', () => {
    sandbox.writePackageJson({
      dependencies: {
        react: '^18.0.0',
        'react-dom': '^18.2.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {
          react: {current: '18.0.0', latest: '19.0.0', wanted: '18.0.0'},
        },
        undefined,
        {'react-dom': null} // simulate registry failure
      ),
    });

    // react-dom skipped, react group still emitted with just react
    expect(result.wave_b).toHaveLength(1);
    expect(result.wave_b[0]?.packages).toHaveLength(1);
    expect(result.wave_b[0]?.packages[0]?.name).toBe('react');
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.name).toBe('react-dom');
    expect(result.skipped[0]?.reason).toBe('registry-unresolved');
  });

  test('sibling expansion: group with zero outdated members is omitted entirely', () => {
    // Only foo (singleton) is outdated; react group has no outdated members
    // → react group must not appear in any wave, even if react and react-dom
    //   are present in package.json
    sandbox.writePackageJson({
      dependencies: {
        foo: '^1.2.3',
        react: '^19.0.0',
        'react-dom': '^19.0.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {
          foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
        },
        undefined,
        // These would never be called; react group has no outdated trigger
        {}
      ),
    });

    expect(result.wave_a).toHaveLength(1);
    expect(result.wave_a[0]?.name).toBe('foo');
    expect(result.wave_b).toEqual([]);
    expect(result.skipped).toEqual([]);
  });

  test('sibling expansion: prefix-based group member in package.json is pulled in', () => {
    // @storybook/react is in package.json but not flagged outdated.
    // storybook (exact) IS flagged outdated → pull in @storybook/react via pnpm view.
    sandbox.writePackageJson({
      devDependencies: {
        '@storybook/react': '^8.0.0',
        storybook: '^8.0.0',
      },
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {
          storybook: {current: '8.0.0', latest: '9.0.0', wanted: '8.0.0'},
        },
        undefined,
        {'@storybook/react': '9.0.0'}
      ),
    });

    expect(result.wave_b).toHaveLength(1);
    const group = result.wave_b.at(0);
    expect(group?.group).toBe('storybook');
    expect(group?.packages).toHaveLength(2);
    const sbReact = group?.packages.find((p) => p.name === '@storybook/react');
    expect(sbReact?.latest).toBe('9.0.0');
    expect(sbReact?.kind).toBe('major');
  });

  test('sibling expansion: current version comes from node_modules, not the spec', () => {
    sandbox.writePackageJson({
      devDependencies: {
        '@storybook/react': '^8.0.0',
        storybook: '^8.0.0',
      },
    });
    // @storybook/react is already on 9.0.0 in node_modules even though the
    // package.json spec still floors at ^8.0.0.
    mkdirSync(path.join(sandbox.root, 'node_modules', '@storybook', 'react'), {
      recursive: true,
    });
    writeFileSync(
      path.join(
        sandbox.root,
        'node_modules',
        '@storybook',
        'react',
        'package.json'
      ),
      JSON.stringify({name: '@storybook/react', version: '9.0.0'}),
      'utf8'
    );

    const result = computeUpdates({
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner(
        {storybook: {current: '8.0.0', latest: '9.0.0', wanted: '8.0.0'}},
        undefined,
        {'@storybook/react': '9.0.0'}
      ),
    });

    const sbReact = result.wave_b[0]?.packages.find(
      (p) => p.name === '@storybook/react'
    );
    expect(sbReact?.current).toBe('9.0.0');
    // current === latest → classified patch (no-op), not major.
    expect(sbReact?.kind).toBe('patch');
  });
});

describe('update-deps run: group membership', () => {
  test.each(
    [
      {
        allNames: ['react', 'react-dom', '@types/react', 'lodash'],
        expected: ['@types/react', 'react', 'react-dom'],
        group: 'react',
        name: 'resolveGroupMembers returns all package.json members for an exact-name group',
      },
      {
        allNames: [
          'storybook',
          '@storybook/react',
          '@storybook/addon-essentials',
          'react',
        ],
        expected: [
          '@storybook/addon-essentials',
          '@storybook/react',
          'storybook',
        ],
        group: 'storybook',
        name: 'resolveGroupMembers handles prefix-based groups',
      },
      {
        allNames: ['lodash', 'react'],
        expected: [],
        group: 'singleton:lodash',
        name: 'resolveGroupMembers returns empty array for singleton groups',
      },
    ].map((row) => [row.name, row] as const)
  )('%s', (_name, {allNames, expected, group}) => {
    expect(
      resolveGroupMembers(group, allNames).toSorted((left, right) =>
        left.localeCompare(right)
      )
    ).toEqual(expected);
  });
});

describe('update-deps run: CLI', () => {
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

  test('--emit-updates writes the schema to disk and exits 0', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.2.3'}});
    const outPath = path.join(sandbox.root, 'updates.json');
    const fixedNow = new Date('2026-05-10T12:34:56.000Z');

    const exit = run(['--emit-updates', outPath], {
      cwd: sandbox.root,
      now: () => fixedNow,
      pnpmRunner: makePnpmRunner({
        foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
      }),
    });

    expect(exit).toBe(0);
    const written = readFileSync(outPath, 'utf8');
    const parsed = JSON.parse(written) as {
      generated_at: string;
      schema_version: number;
      skipped: unknown[];
      snoozed: unknown[];
      wave_a: {group: string; kind: string; name: string}[];
      wave_b: unknown[];
    };
    expect(parsed.schema_version).toBe(1);
    expect(parsed.generated_at).toBe('2026-05-10T12:34:56.000Z');
    expect(parsed.wave_a).toHaveLength(1);
    expect(parsed.wave_a[0]?.name).toBe('foo');
    expect(parsed.wave_a[0]?.kind).toBe('minor');
    expect(parsed.wave_b).toEqual([]);
    expect(parsed.skipped).toEqual([]);
    expect(parsed.snoozed).toEqual([]);
  });

  test('--emit-updates creates parent directories on demand', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.2.3'}});
    const outPath = path.join(sandbox.root, 'a', 'b', 'updates.json');

    const exit = run(['--emit-updates', outPath], {
      cwd: sandbox.root,
      pnpmRunner: makePnpmRunner({
        foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
      }),
    });

    expect(exit).toBe(0);
    expect(() => readFileSync(outPath, 'utf8')).not.toThrow();
  });

  test.each(
    [
      {
        argv: (): string[] => ['--emit-updates'],
        expectedError: '--emit-updates',
        name: 'rejects when --emit-updates is missing a value',
      },
      {
        argv: (): string[] => [],
        expectedError: '--emit-updates',
        name: 'rejects when --emit-updates is omitted entirely',
      },
      {
        argv: (root: string): string[] => [
          '--emit-updates',
          path.join(root, 'x.json'),
          '--bogus',
        ],
        expectedError: 'unknown flag',
        name: 'rejects unknown flags',
      },
    ].map((row) => [row.name, row] as const)
  )('%s', (_name, {argv, expectedError}) => {
    const exit = run(argv(sandbox.root), {cwd: sandbox.root});
    expect(exit).toBe(1);
    expect(stdio.errors.join('')).toContain(expectedError);
  });

  test('--help prints usage and exits 0', () => {
    const exit = run(['--help'], {cwd: sandbox.root});
    expect(exit).toBe(0);
    expect(stdio.outputs.join('')).toContain('Usage: gaia update-deps run');
  });
});

describe('update-deps run: release-age cooldown', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = setupSandbox();
  });

  afterEach(() => {
    sandbox.cleanup();
  });

  const ANCIENT = '2025-01-01T00:00:00.000Z';
  const AGED = '2026-05-20T00:00:00.000Z';
  const TOO_YOUNG = '2026-05-30T00:00:00.000Z';

  test('caps latest to the newest aged version at or below latest', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
    writeWorkspace(sandbox.root, 10_080);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner(
        {foo: {current: '1.0.0', latest: '1.3.0', wanted: '1.3.0'}},
        undefined,
        undefined,
        {
          foo: {
            '1.0.0': ANCIENT,
            '1.1.0': AGED,
            '1.2.0': AGED,
            '1.3.0': TOO_YOUNG,
          },
        }
      ),
    });

    expect(result.skipped).toEqual([]);
    expect(result.wave_a).toHaveLength(1);
    expect(result.wave_a[0]?.name).toBe('foo');
    expect(result.wave_a[0]?.latest).toBe('1.2.0');
    expect(result.wave_a[0]?.kind).toBe('minor');
    // wanted is clamped so it never exceeds the capped latest.
    expect(result.wave_a[0]?.wanted).toBe('1.2.0');
  });

  test('skips a package when every upgrade is younger than the cooldown', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
    writeWorkspace(sandbox.root, 10_080);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner(
        {foo: {current: '1.0.0', latest: '1.3.0', wanted: '1.3.0'}},
        undefined,
        undefined,
        {foo: {'1.0.0': ANCIENT, '1.3.0': TOO_YOUNG}}
      ),
    });

    expect(result.wave_a).toEqual([]);
    expect(result.wave_b).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.name).toBe('foo');
    expect(result.skipped[0]?.reason).toBe('release-age-cooldown');
    expect(result.skipped[0]?.latest).toBe('1.3.0');
  });

  test('leaves latest untouched when it is already old enough', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
    writeWorkspace(sandbox.root, 10_080);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner(
        {foo: {current: '1.0.0', latest: '1.2.0', wanted: '1.2.0'}},
        undefined,
        undefined,
        {foo: {'1.0.0': ANCIENT, '1.2.0': AGED}}
      ),
    });

    expect(result.skipped).toEqual([]);
    expect(result.wave_a).toHaveLength(1);
    expect(result.wave_a[0]?.latest).toBe('1.2.0');
  });

  test('ignores prerelease versions when capping', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
    writeWorkspace(sandbox.root, 10_080);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner(
        {foo: {current: '1.0.0', latest: '1.3.0', wanted: '1.3.0'}},
        undefined,
        undefined,
        {
          foo: {
            '1.0.0': ANCIENT,
            '1.2.0': AGED,
            '1.3.0': TOO_YOUNG,
            '1.3.0-beta.1': AGED,
          },
        }
      ),
    });

    // 1.3.0-beta.1 is aged and at/below latest, but prereleases are excluded.
    expect(result.wave_a[0]?.latest).toBe('1.2.0');
  });

  test('disabled when pnpm-workspace.yaml has no minimumReleaseAge', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
    // No pnpm-workspace.yaml written. The runner provides no time table, so a
    // stray cooldown lookup would fall through to "unexpected args" and skip
    // foo; this asserts the cooldown never runs.

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner({
        foo: {current: '1.0.0', latest: '1.3.0', wanted: '1.3.0'},
      }),
    });

    expect(result.skipped).toEqual([]);
    expect(result.wave_a).toHaveLength(1);
    expect(result.wave_a[0]?.latest).toBe('1.3.0');
  });

  test('minimumReleaseAge of 0 disables the cooldown', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
    writeWorkspace(sandbox.root, 0);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner({
        foo: {current: '1.0.0', latest: '1.3.0', wanted: '1.3.0'},
      }),
    });

    expect(result.skipped).toEqual([]);
    expect(result.wave_a[0]?.latest).toBe('1.3.0');
  });

  describe('minimumReleaseAgeExclude', () => {
    const OUTDATED = {current: '1.0.0', latest: '1.3.0', wanted: '1.3.0'};
    const FOO_TIMES = {
      '1.0.0': ANCIENT,
      '1.1.0': AGED,
      '1.2.0': TOO_YOUNG,
      '1.3.0': TOO_YOUNG,
    };

    // Omitting `times` makes any publish-time lookup fail, which would skip
    // the package as unresolved.
    const computeWithExcludes = (
      excludes: readonly string[],
      name = 'foo',
      times?: Record<string, string>
    ): ReturnType<typeof computeUpdates> => {
      sandbox.writePackageJson({dependencies: {[name]: '^1.0.0'}});
      writeWorkspaceWithExcludes(sandbox.root, 10_080, excludes);

      return computeUpdates({
        cwd: sandbox.root,
        now: RELEASE_AGE_NOW,
        pnpmRunner: makePnpmRunner(
          {[name]: OUTDATED},
          undefined,
          undefined,
          times === undefined ? undefined : {[name]: times}
        ),
      });
    };

    test.each([
      ['a bare name', ['foo'], 'foo'],
      ['a name pattern', ['fo*'], 'foo'],
      ['a scoped pattern', ['@acme/*'], '@acme/widget'],
      ['an exact latest', ['foo@1.3.0'], 'foo'],
      ['an exact scoped latest', ['@acme/widget@1.3.0'], '@acme/widget'],
      ['a version union naming latest', ['foo@1.2.0 || 1.3.0'], 'foo'],
    ])(
      '%s admits the uncapped latest with no publish-time lookup',
      (_label, excludes, name) => {
        const result = computeWithExcludes(excludes, name);

        expect(result.skipped).toEqual([]);
        expect(result.wave_a[0]?.latest).toBe('1.3.0');
      }
    );

    test('a name@version entry admits that version and caps a newer one', () => {
      const result = computeWithExcludes(['foo@1.2.0'], 'foo', FOO_TIMES);

      expect(result.skipped).toEqual([]);
      expect(result.wave_a[0]?.latest).toBe('1.2.0');
    });

    test.each([
      ['another package', ['bar']],
      ['a name that only shares a prefix', ['fo']],
      ['a name that only shares a suffix', ['oo']],
      ['a version of another package', ['bar@1.3.0']],
      ['a version that is not published', ['foo@9.9.9']],
      ['a range, which pnpm rejects', ['foo@^1.3.0']],
      ['a name pattern with a version, which pnpm rejects', ['fo*@1.3.0']],
    ])('an entry for %s leaves the cooldown in force', (_label, excludes) => {
      const result = computeWithExcludes(excludes, 'foo', FOO_TIMES);

      expect(result.skipped).toEqual([]);
      expect(result.wave_a[0]?.latest).toBe('1.1.0');
    });

    test('a flow-style list is read like a block list', () => {
      sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
      writeFileSync(
        path.join(sandbox.root, 'pnpm-workspace.yaml'),
        'minimumReleaseAge: 10080\nminimumReleaseAgeExclude: [foo]\n',
        'utf8'
      );

      const result = computeUpdates({
        cwd: sandbox.root,
        now: RELEASE_AGE_NOW,
        pnpmRunner: makePnpmRunner({foo: OUTDATED}),
      });

      expect(result.wave_a[0]?.latest).toBe('1.3.0');
    });

    test('an unparsable workspace file exempts nothing', () => {
      sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
      writeFileSync(
        path.join(sandbox.root, 'pnpm-workspace.yaml'),
        'minimumReleaseAge: 10080\nminimumReleaseAgeExclude:\n  - @foo\n',
        'utf8'
      );

      const result = computeUpdates({
        cwd: sandbox.root,
        now: RELEASE_AGE_NOW,
        pnpmRunner: makePnpmRunner({foo: OUTDATED}, undefined, undefined, {
          foo: FOO_TIMES,
        }),
      });

      expect(result.wave_a[0]?.latest).toBe('1.1.0');
    });

    test('a non-matching entry still skips when nothing has aged', () => {
      const result = computeWithExcludes(['bar'], 'foo', {
        '1.0.0': ANCIENT,
        '1.3.0': TOO_YOUNG,
      });

      expect(result.skipped[0]?.reason).toBe('release-age-cooldown');
    });
  });

  test('records release-age-unresolved when the time lookup fails', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.0.0'}});
    writeWorkspace(sandbox.root, 10_080);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner(
        {foo: {current: '1.0.0', latest: '1.3.0', wanted: '1.3.0'}},
        undefined,
        undefined,
        {foo: null}
      ),
    });

    expect(result.wave_a).toEqual([]);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.name).toBe('foo');
    expect(result.skipped[0]?.reason).toBe('release-age-unresolved');
  });

  test('caps a sibling-expanded version too', () => {
    sandbox.writePackageJson({
      dependencies: {'@react-router/serve': '^7.0.0', 'react-router': '^7.0.0'},
    });
    writeWorkspace(sandbox.root, 10_080);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner(
        {'react-router': {current: '7.0.0', latest: '7.2.0', wanted: '7.2.0'}},
        undefined,
        {'@react-router/serve': '7.3.0'},
        {
          '@react-router/serve': {
            '7.0.0': ANCIENT,
            '7.2.0': AGED,
            '7.3.0': TOO_YOUNG,
          },
          'react-router': {'7.0.0': ANCIENT, '7.2.0': AGED},
        }
      ),
    });

    expect(result.skipped).toEqual([]);
    expect(result.wave_a).toHaveLength(2);
    const rrd = result.wave_a.find(
      (entry) => entry.name === '@react-router/serve'
    );
    expect(rrd?.latest).toBe('7.2.0');
    expect(rrd?.kind).toBe('minor');
  });

  test('an up-to-date sibling (current === latest) is still included', () => {
    sandbox.writePackageJson({
      dependencies: {'@react-router/serve': '^7.2.0', 'react-router': '^7.1.0'},
    });
    writeWorkspace(sandbox.root, 10_080);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: makePnpmRunner(
        {'react-router': {current: '7.1.0', latest: '7.2.0', wanted: '7.2.0'}},
        undefined,
        {'@react-router/serve': '7.2.0'},
        // No time table for @react-router/serve: it is up to date, so the
        // cooldown must not attempt a lookup for it.
        {'react-router': {'7.1.0': ANCIENT, '7.2.0': AGED}}
      ),
    });

    expect(result.skipped).toEqual([]);
    expect(result.wave_a).toHaveLength(2);
    const rrd = result.wave_a.find(
      (entry) => entry.name === '@react-router/serve'
    );
    expect(rrd).toBeDefined();
    expect(rrd?.kind).toBe('patch');
    expect(rrd?.latest).toBe('7.2.0');
  });
});

describe('update-deps run: preview payload fields', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = setupSandbox();
  });

  afterEach(() => {
    sandbox.cleanup();
  });

  test.each(
    (
      [
        {
          cases: [
            ['0.4.0', '0.5.0', 'nonsemver'],
            ['0.4.0', '1.0.0', 'nonsemver'],
          ],
          name: 'classifyBucket buckets a pre-1.0 current as nonsemver',
        },
        {
          cases: [
            ['1.2.3', '1.2.4', 'patch'],
            ['1.2.3', '1.3.0', 'minor'],
            ['1.2.3', '2.0.0', 'major'],
          ],
          name: 'classifyBucket falls back to patch/minor/major at or above 1.0',
        },
      ] satisfies ClassificationRow[]
    ).map((row) => [row.name, row] as const)
  )('%s', (_name, {cases}) => {
    for (const [current, latest, expected] of cases) {
      expect(classifyBucket(current, latest)).toBe(expected);
    }
  });

  test('each wave entry carries a display bucket; 0.x is nonsemver', () => {
    sandbox.writePackageJson({
      dependencies: {foo: '^1.2.3', tiny: '^0.4.0'},
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      now: PREVIEW_NOW,
      pnpmRunner: makePnpmRunner({
        foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
        tiny: {current: '0.4.0', latest: '0.5.0', wanted: '0.5.0'},
      }),
    });

    const foo = result.wave_a.find((entry) => entry.name === 'foo');
    const tiny = result.wave_a.find((entry) => entry.name === 'tiny');
    expect(foo?.bucket).toBe('minor');
    expect(tiny?.bucket).toBe('nonsemver');
  });

  test('total_count counts every package; actionable_count equals it with no ledger', () => {
    sandbox.writePackageJson({
      dependencies: {bar: '^4.5.0', foo: '^1.2.3'},
    });

    const result = computeUpdates({
      cwd: sandbox.root,
      now: PREVIEW_NOW,
      pnpmRunner: makePnpmRunner({
        bar: {current: '4.5.0', latest: '4.5.1', wanted: '4.5.1'},
        foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
      }),
    });

    expect(result.total_count).toBe(2);
    expect(result.actionable_count).toBe(2);
  });

  test('a snoozed group drops out of actionable_count but not total_count', () => {
    sandbox.writePackageJson({
      dependencies: {
        '@react-router/serve': '^7.1.0',
        foo: '^1.2.3',
        'react-router': '^7.1.0',
      },
    });
    saveDeclines(sandbox.root, [
      {
        declined_at: PREVIEW_NOW().toISOString(),
        group: 'react-router',
        targets: {'@react-router/serve': '7.2.0', 'react-router': '7.2.0'},
      },
    ]);

    const result = computeUpdates({
      cwd: sandbox.root,
      now: PREVIEW_NOW,
      pnpmRunner: makePnpmRunner({
        '@react-router/serve': {
          current: '7.1.0',
          latest: '7.2.0',
          wanted: '7.2.0',
        },
        foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
        'react-router': {current: '7.1.0', latest: '7.2.0', wanted: '7.2.0'},
      }),
    });

    // 3 outstanding (foo + 2 react-router); the snoozed react-router group
    // leaves only foo actionable.
    expect(result.total_count).toBe(3);
    expect(result.actionable_count).toBe(1);
    // The snoozed group is surfaced per-group for the preview to default-skip.
    expect(result.snoozed).toEqual([
      {
        group: 'react-router',
        resurfaces_at: new Date(
          PREVIEW_NOW().getTime() + 14 * 24 * 60 * 60 * 1000
        ).toISOString(),
        snoozed_at: PREVIEW_NOW().toISOString(),
        targets: {'@react-router/serve': '7.2.0', 'react-router': '7.2.0'},
      },
    ]);
  });

  test('snoozed is empty when the ledger has no matching active decline', () => {
    sandbox.writePackageJson({dependencies: {foo: '^1.2.3'}});

    const result = computeUpdates({
      cwd: sandbox.root,
      now: PREVIEW_NOW,
      pnpmRunner: makePnpmRunner({
        foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
      }),
    });

    expect(result.snoozed).toEqual([]);
  });
});

describe('update-deps run: frontend package root', () => {
  let root: string;

  beforeEach(() => {
    // Registry-less workspace: the built-in default puts the app in apps/web/.
    root = mkdtempSync(path.join(tmpdir(), 'gaia-update-deps-workspace-'));
    writeBuiltinDescriptor(root);
    execFileSync('git', ['init', '-q', '-b', 'main'], {cwd: root});
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({gaia: {updateDepsHold: {vite: '8.0'}}, name: 'root'}),
      'utf8'
    );
    mkdirSync(path.join(root, 'apps', 'web', 'node_modules', 'vite'), {
      recursive: true,
    });
    writeFileSync(
      path.join(root, 'apps', 'web', 'package.json'),
      JSON.stringify({
        dependencies: {foo: '^1.2.3', vite: '8.0.16'},
        name: 'web',
      }),
      'utf8'
    );
    writeFileSync(
      path.join(root, 'apps', 'web', 'node_modules', 'vite', 'package.json'),
      JSON.stringify({name: 'vite', version: '8.0.16'}),
      'utf8'
    );
  });

  afterEach(() => {
    rmSync(root, {force: true, recursive: true});
  });

  const fakeOutdated: FakeOutdated = {
    foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
    vite: {current: '8.0.16', latest: '8.1.0', wanted: '8.1.0'},
  };

  test.each([
    ['the repo root', ''],
    ['inside apps/web/', 'apps/web'],
  ])(
    'lists the web packages and honors the root hold, from %s',
    (_label, cwdRelative) => {
      const cwds: string[] = [];
      const runner = makePnpmRunner(
        fakeOutdated,
        undefined,
        undefined,
        undefined,
        {vite: ['8.0.16', '8.0.17', '8.1.0']}
      );
      const result = computeUpdates({
        cwd: path.join(root, cwdRelative),
        pnpmRunner: (args, options) => {
          cwds.push(options.cwd);

          return runner(args, options);
        },
      });

      expect(result.wave_a.map((entry) => entry.name)).toEqual(['foo', 'vite']);
      // The root hold capped vite to the 8.0 line.
      expect(result.wave_a.find((entry) => entry.name === 'vite')?.latest).toBe(
        '8.0.17'
      );
      // `pnpm outdated` ran in the package and at the workspace root.
      expect(cwds.some((cwd) => cwd.endsWith('/apps/web'))).toBe(true);
      expect(cwds).toContain(realpathSync(root));
    }
  );

  test('a root-only devDependency reaches the payload from the root run', () => {
    writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({
        devDependencies: {'lint-staged': '~17.6.0'},
        name: 'root',
      }),
      'utf8'
    );
    const runner = makePnpmRunner({
      foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
      'lint-staged': {current: '17.6.0', latest: '17.6.2', wanted: '17.6.2'},
    });
    const result = computeUpdates({
      cwd: root,
      pnpmRunner: (args, options) =>
        args[0] === 'outdated' && options.cwd !== realpathSync(root) ?
          makePnpmRunner({
            foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
          })(args, options)
        : runner(args, options),
    });
    const names = result.wave_a.map((entry) => entry.name);

    expect(names).toEqual(['foo', 'lint-staged']);
    expect(result.wave_a.filter((entry) => entry.name === 'foo')).toHaveLength(
      1
    );
    // The spec comes from the root manifest: `~17.6.0` is not pinned.
    expect(
      result.wave_a.find((entry) => entry.name === 'lint-staged')?.is_pinned
    ).toBe(false);
    expect(result.total_count).toBe(2);
  });

  test('sibling expansion reads the installed version from apps/web/node_modules', () => {
    writeFileSync(
      path.join(root, 'apps', 'web', 'package.json'),
      JSON.stringify({
        devDependencies: {'@storybook/react': '^8.0.0', storybook: '^8.0.0'},
        name: 'web',
      }),
      'utf8'
    );
    // Installed at 9.0.0 although the spec floors at ^8.0.0; a read from any
    // other node_modules falls back to the spec floor and reports 8.0.0.
    mkdirSync(
      path.join(root, 'apps', 'web', 'node_modules', '@storybook', 'react'),
      {recursive: true}
    );
    writeFileSync(
      path.join(
        root,
        'apps',
        'web',
        'node_modules',
        '@storybook',
        'react',
        'package.json'
      ),
      JSON.stringify({name: '@storybook/react', version: '9.0.0'}),
      'utf8'
    );

    const result = computeUpdates({
      cwd: root,
      pnpmRunner: makePnpmRunner(
        {storybook: {current: '8.0.0', latest: '9.0.0', wanted: '8.0.0'}},
        undefined,
        {'@storybook/react': '9.0.0'}
      ),
    });

    const sbReact = result.wave_b[0]?.packages.find(
      (p) => p.name === '@storybook/react'
    );
    expect(sbReact?.current).toBe('9.0.0');
  });

  test('a malformed registry makes the run exit non-zero with the gaia-packages message and writes no payload', () => {
    mkdirSync(path.join(root, '.gaia'), {recursive: true});
    writeFileSync(path.join(root, '.gaia', 'packages.json'), '{not json');
    const stdio = captureStdio();
    const outPath = path.join(root, 'out', 'updates.json');
    const exit = run(['--emit-updates', outPath], {
      cwd: root,
      pnpmRunner: makePnpmRunner(fakeOutdated),
    });
    stdio.restore();

    expect(exit).not.toBe(0);
    expect(stdio.errors.join('')).toContain('gaia-packages:');
    expect(existsSync(outPath)).toBe(false);
  });
});

describe('update-deps run: CLI workspace member', () => {
  let root: string;

  const writeJson = (relative: string, contents: unknown): void => {
    const target = path.join(root, relative);

    mkdirSync(path.dirname(target), {recursive: true});
    writeFileSync(target, JSON.stringify(contents), 'utf8');
  };

  const writeMemberList = (members: readonly string[]): void => {
    const lines = members.map((member) => `  - ${member}`);

    writeFileSync(
      path.join(root, 'pnpm-workspace.yaml'),
      ['packages:', ...lines, ''].join('\n'),
      'utf8'
    );
  };

  type Call = {args: readonly string[]; cwd: string};

  const recordingRunner = (
    outdatedByCwd: Record<string, FakeOutdated>,
    calls: Call[]
  ): PnpmRunner => {
    const noViews = makePnpmRunner({});

    return (args, options) => {
      calls.push({args, cwd: options.cwd});

      if (args[0] === 'outdated') {
        const fake = outdatedByCwd[options.cwd] ?? {};

        return {
          status: Object.keys(fake).length === 0 ? 0 : 1,
          stderr: '',
          stdout: JSON.stringify(fake),
        };
      }

      return noViews(args, options);
    };
  };

  beforeEach(() => {
    root = realpathSync(
      mkdtempSync(path.join(tmpdir(), 'gaia-update-deps-cli-member-'))
    );
    writeBuiltinDescriptor(root);
    execFileSync('git', ['init', '-q', '-b', 'main'], {cwd: root});
    writeJson('package.json', {name: 'root'});
    writeJson('apps/web/package.json', {
      dependencies: {foo: '^1.2.3'},
      name: 'web',
    });
  });

  afterEach(() => {
    rmSync(root, {force: true, recursive: true});
  });

  test('an adopter tree emits the app payload and runs pnpm outdated only in the app and the root', () => {
    writeMemberList(['apps/web']);
    const calls: Call[] = [];
    const result = computeUpdates({
      cwd: root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: recordingRunner(
        {
          [path.join(root, 'apps', 'web')]: {
            foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
          },
        },
        calls
      ),
    });

    expect(result.wave_a).toEqual([
      {
        bucket: 'minor',
        current: '1.2.3',
        group: 'singleton:foo',
        is_pinned: false,
        kind: 'minor',
        latest: '1.3.0',
        name: 'foo',
        wanted: '1.3.0',
      },
    ]);
    expect(result.wave_b).toEqual([]);
    expect(calls).toEqual([
      {args: ['outdated', '--json'], cwd: path.join(root, 'apps', 'web')},
      {args: ['outdated', '--json'], cwd: root},
    ]);
  });

  test('a listed member whose manifest is absent runs no member pass and does not throw', () => {
    writeMemberList(['apps/web', '.gaia/cli']);
    const calls: Call[] = [];

    expect(() =>
      computeUpdates({
        cwd: root,
        now: RELEASE_AGE_NOW,
        pnpmRunner: recordingRunner({}, calls),
      })
    ).not.toThrow();
    expect(calls.map((call) => call.cwd)).not.toContain(
      path.join(root, '.gaia/cli')
    );
  });

  test('an outdated member devDependency is emitted with its workspace and discovered in the member directory', () => {
    writeMemberList(['apps/web', '.gaia/cli']);
    writeJson('.gaia/cli/package.json', {
      devDependencies: {vitest: '4.0.0'},
      name: '@gaia-harness/cli',
    });
    const calls: Call[] = [];
    const memberDirectory = path.join(root, '.gaia/cli');
    const result = computeUpdates({
      cwd: root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: recordingRunner(
        {
          [memberDirectory]: {
            vitest: {current: '4.0.0', latest: '4.0.2', wanted: '4.0.2'},
          },
        },
        calls
      ),
    });

    expect(result.wave_a).toEqual([
      {
        bucket: 'patch',
        current: '4.0.0',
        group: 'vitest',
        is_pinned: true,
        kind: 'patch',
        latest: '4.0.2',
        name: 'vitest',
        wanted: '4.0.2',
        workspace: '.gaia/cli',
      },
    ]);
    expect(
      calls
        .filter((call) => call.args[0] === 'outdated')
        .map((call) => call.cwd)
    ).toContain(memberDirectory);
  });

  test('a name outdated in the app and the member appears once per workspace, and only the member copy carries a workspace', () => {
    writeMemberList(['apps/web', '.gaia/cli']);
    writeJson('.gaia/cli/package.json', {
      devDependencies: {foo: '1.2.3'},
      name: '@gaia-harness/cli',
    });
    const result = computeUpdates({
      cwd: root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: recordingRunner(
        {
          [path.join(root, '.gaia/cli')]: {
            foo: {current: '1.2.3', latest: '1.4.0', wanted: '1.4.0'},
          },
          [path.join(root, 'apps', 'web')]: {
            foo: {current: '1.2.3', latest: '1.3.0', wanted: '1.3.0'},
          },
        },
        []
      ),
    });

    expect(result.wave_a.map((entry) => [entry.name, entry.workspace])).toEqual(
      [
        ['foo', undefined],
        ['foo', '.gaia/cli'],
      ]
    );
    expect('workspace' in (result.wave_a[0] ?? {})).toBe(false);
  });

  test('a companion group never mixes the app and the member in one Wave B group', () => {
    writeMemberList(['apps/web', '.gaia/cli']);
    writeJson('apps/web/package.json', {
      dependencies: {vite: '^7.0.0'},
      name: 'web',
    });
    writeJson('.gaia/cli/package.json', {
      devDependencies: {vite: '7.0.0'},
      name: '@gaia-harness/cli',
    });
    const result = computeUpdates({
      cwd: root,
      now: RELEASE_AGE_NOW,
      pnpmRunner: recordingRunner(
        {
          [path.join(root, '.gaia/cli')]: {
            vite: {current: '7.0.0', latest: '8.0.0', wanted: '7.0.0'},
          },
          [path.join(root, 'apps', 'web')]: {
            vite: {current: '7.0.0', latest: '8.0.0', wanted: '7.0.0'},
          },
        },
        []
      ),
    });

    expect(
      result.wave_b.map((group) => group.packages.map((pkg) => pkg.workspace))
    ).toEqual([[undefined], ['.gaia/cli']]);
  });
});
