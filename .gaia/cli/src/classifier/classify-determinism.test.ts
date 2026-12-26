/**
 * Exercises the determinism classifier AST helper
 * (`.gaia/scripts/classifier/classify-determinism.mjs`), which labels a
 * touched source file STRICT (deterministic) or
 * EMERGENT (clock-/entropy-/I-O-bound or tree-dependent). The label picks the
 * worthiness judgment arm and evidence. Path scopes the candidate set; content decides. The bias is
 * deliberate: err EMERGENT. Over-strict is the worse failure.
 *
 * The helper ships to adopters (manifest `owned`, run by shipped hooks); this
 * test is maintainer-only because `.gaia/cli/src` is release-excluded.
 *
 * The helper resolves `typescript` from `node_modules`; this `.gaia/cli`
 * workspace carries its own `typescript` devDependency, so the test runner
 * can exec it. Synthetic fixtures are fed through `--stdin` (the path
 * argument names the file identity for path scoping and `.ts`-vs-`.tsx`
 * script kind; stdin supplies the bytes). The three named real fixtures are
 * classified from disk by repo-relative path.
 */
import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {execFileSync, spawnSync} from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {resolveRepoRootFromImportMeta} from '../util/repo-root-fixture.js';
import {TYPESCRIPT_SPAWN_TIMEOUT} from '../util/run-typescript-fixture.js';
import {runOnParserlessTypescript} from '../util/typescript-stub-fixture.js';

const REPO_ROOT = resolveRepoRootFromImportMeta(import.meta.url);
const HELPER = path.join(
  REPO_ROOT,
  '.gaia/scripts/classifier/classify-determinism.mjs'
);

// The helper resolves `typescript` by walking up from its own location to the
// repo-root node_modules. The GAIA: CLI Tests workflow installs deps only in
// `.gaia/cli`, so typescript lives there, not at the (uninstalled) repo root.
// Expose `.gaia/cli/node_modules` via NODE_PATH so the exec'd helper resolves
// typescript whether or not the repo root is installed.
const HELPER_ENV = {
  ...process.env,
  NODE_PATH: path.join(REPO_ROOT, '.gaia/cli/node_modules'),
};

type Classification = {
  classification: 'emergent' | 'route' | 'strict';
  file: string;
  reasons: string[];
};

// The classifier reads the package registry from its working directory, so the
// suite runs it from a scratch tree with no `.gaia/packages.json`: the built-in
// default (the app at `apps/web/`), the 2.0.0 layout, whatever shape the real
// checkout is in. The package descriptor is copied in from the real checkout;
// the two util sources come from `fixtures/`, frozen copies of helpers the
// template no longer ships, so the regressions they pin keep a subject.
let FIXTURE_ROOT = '';

const FIXTURE_SOURCES = path.join(import.meta.dirname, 'fixtures');

// Where a real app file lives in this checkout: under `apps/web/` once the app
// has moved, at the repo root before.
const realAppFile = (frontendRelativePath: string): string => {
  const moved = path.join(REPO_ROOT, frontendRelativePath);

  return existsSync(moved) ? moved : (
      path.join(REPO_ROOT, frontendRelativePath.replace(/^frontend\//, ''))
    );
};

beforeAll(() => {
  FIXTURE_ROOT = mkdtempSync(path.join(os.tmpdir(), 'classify-determinism-'));

  for (const [file, source] of [
    [
      'apps/web/app/utils/date.ts',
      path.join(FIXTURE_SOURCES, 'date.ts.fixture'),
    ],
    [
      'apps/web/app/utils/string.ts',
      path.join(FIXTURE_SOURCES, 'string.ts.fixture'),
    ],
    ['apps/web/gaia.package.json', realAppFile('apps/web/gaia.package.json')],
  ] as const) {
    mkdirSync(path.join(FIXTURE_ROOT, path.dirname(file)), {recursive: true});
    copyFileSync(source, path.join(FIXTURE_ROOT, file));
  }
});

afterAll(() => {
  rmSync(FIXTURE_ROOT, {force: true, recursive: true});
});

// Classify a real file on disk by its repo-relative path.
const classifyFile = (repoRelativePath: string): Classification => {
  const out = execFileSync('node', [HELPER, repoRelativePath], {
    cwd: FIXTURE_ROOT,
    encoding: 'utf8',
    env: HELPER_ENV,
  });

  return JSON.parse(out) as Classification;
};

// Classify synthetic source bytes fed through stdin. `fileIdentity` is the
// repo-relative path used for path scoping and script-kind selection.
const classifySource = (
  fileIdentity: string,
  source: string
): Classification => {
  const out = execFileSync('node', [HELPER, fileIdentity, '--stdin'], {
    cwd: FIXTURE_ROOT,
    encoding: 'utf8',
    env: HELPER_ENV,
    input: source,
  });

  return JSON.parse(out) as Classification;
};

// Run the classifier in a scratch tree carrying its own registry and
// descriptor files, written as literals so the case outlives the registry
// flip in the real checkout.
const withTree = <T>(
  files: Record<string, string>,
  run: (cwd: string) => T
): T => {
  const tree = mkdtempSync(path.join(os.tmpdir(), 'classify-packages-'));

  try {
    for (const [relative, content] of Object.entries(files)) {
      mkdirSync(path.join(tree, path.dirname(relative)), {recursive: true});
      writeFileSync(path.join(tree, relative), content);
    }

    return run(tree);
  } finally {
    rmSync(tree, {force: true, recursive: true});
  }
};

const descriptor = (strict: string[]): string =>
  JSON.stringify({
    globs: {
      dependencyManifests: ['package.json'],
      doctorConfigs: ['doctor.config.*'],
      emergentTests: ['app/**/*.test.ts'],
      preCommitSource: ['app/**'],
      strictCandidates: strict,
      unitTests: ['app/**/*.test.ts'],
    },
    name: 'web',
    schemaVersion: 1,
    wiki: {
      flowPaths: ['app/'],
      inventoryPaths: ['app/'],
      sourcePaths: ['app/'],
    },
  });

type SourceCase = {
  classification: Classification['classification'];
  file: string;
  name: string;
  reasons?: RegExp[];
  source: string;
};

// One test per row, titled with the full row name (`$name` would truncate).
const eachSourceCase = (cases: SourceCase[]): void => {
  test.each(cases.map((row) => [row.name, row] as const))(
    '%s',
    (_name, row) => {
      const result = classifySource(row.file, row.source);

      expect(result.classification).toBe(row.classification);

      for (const pattern of row.reasons ?? []) {
        expect(result.reasons.join(' ')).toMatch(pattern);
      }
    }
  );
};

const ADD_SOURCE =
  'export const add = (a: number, b: number): number => a + b;\n';

describe('classify-determinism', () => {
  test('emits the {file, classification, reasons} contract shape', () => {
    const result = classifySource(
      'apps/web/app/utils/example.ts',
      'export const add = (a: number, b: number): number => a + b;\n'
    );

    expect(result.file).toBe('apps/web/app/utils/example.ts');
    expect(result.classification).toBe('strict');
    expect(Array.isArray(result.reasons)).toBe(true);
  });

  describe('condition 1: path scoping', () => {
    eachSourceCase([
      {
        classification: 'emergent',
        file: 'apps/web/app/routes/_index.tsx',
        name: 'classifies a pure file outside the candidate paths EMERGENT',
        reasons: [/path/i],
        source: ADD_SOURCE,
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/components/Foo/utils.tsx',
        name: 'classifies a .tsx file under app/components EMERGENT',
        source: ADD_SOURCE,
      },
      {
        classification: 'strict',
        file: 'apps/web/app/components/Foo/utils.ts',
        name: 'classifies a pure .ts file under app/components STRICT',
        source: ADD_SOURCE,
      },
      {
        classification: 'strict',
        file: 'apps/web/app/services/example/parse.ts',
        name: 'classifies a pure file under app/services STRICT',
        source:
          'export const toUpper = (s: string): string => s.toUpperCase();\n',
      },
    ]);
  });

  describe('condition 2: module-reachable non-determinism', () => {
    eachSourceCase([
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/date.ts',
        name: 'classifies a default-parameter new Date() EMERGENT (the FI-3 fix)',
        reasons: [/new Date/],
        source:
          "import {format} from 'date-fns';\n" +
          "export const formatMY = (date = new Date()): string => format(date, 'MM/yy');\n",
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/clock.ts',
        name: 'classifies a module-level new Date() constant EMERGENT',
        source:
          'const TODAY = new Date();\nexport const year = (): number => TODAY.getFullYear();\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/id.ts',
        name: 'classifies a class-field Math.random() initializer EMERGENT',
        reasons: [/Math\.random/],
        source: 'export class Id {\n  value = Math.random();\n}\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/now.ts',
        name: 'classifies a Date.now() call EMERGENT',
        source: 'export const stamp = (): number => Date.now();\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/token.ts',
        name: 'classifies a crypto usage EMERGENT',
        source: 'export const token = (): string => crypto.randomUUID();\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/config.ts',
        name: 'classifies a top-level await EMERGENT',
        source:
          "const data = await import('./other');\nexport const value = data;\n",
      },
    ]);
  });

  describe('condition 3: hook call-surface rule', () => {
    eachSourceCase([
      {
        classification: 'emergent',
        file: 'apps/web/app/hooks/useThing.ts',
        name: 'classifies a hook reading a react-router runtime hook EMERGENT',
        reasons: [/useNavigate/],
        source:
          "import {useNavigate} from 'react-router';\n" +
          'export const useThing = () => {\n  const navigate = useNavigate();\n  return navigate;\n};\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/go-home.ts',
        name: 'classifies a hook exported only by export default EMERGENT',
        reasons: [/useNavigate/],
        source:
          "import {useNavigate} from 'react-router';\n" +
          'const useGoHome = () => {\n  const navigate = useNavigate();\n  return navigate;\n};\n' +
          'export default useGoHome;\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/hooks/useSize.ts',
        name: 'classifies a hook calling a DOM-layout API EMERGENT',
        source:
          'export const useSize = (el: HTMLElement) => {\n' +
          '  return el.getBoundingClientRect();\n};\n',
      },
      {
        classification: 'strict',
        file: 'apps/web/app/hooks/useToggle.ts',
        name: 'classifies a useState/useMemo-only hook STRICT',
        source:
          "import {useState, useCallback} from 'react';\n" +
          'export const useToggle = () => {\n' +
          '  const [on, setOn] = useState(false);\n' +
          '  const toggle = useCallback(() => setOn((v) => !v), []);\n' +
          '  return {on, toggle};\n};\n',
      },
      {
        classification: 'strict',
        file: 'apps/web/app/hooks/useMedia.ts',
        name: 'classifies a hook using only the allowlisted matchMedia STRICT',
        source:
          "import {useState} from 'react';\n" +
          'export const useMedia = (q: string) => {\n' +
          '  const [match] = useState(() => globalThis.matchMedia(q).matches);\n' +
          '  return match;\n};\n',
      },
      {
        // A hook is a hook even under app/utils/**: judged by its call
        // surface, and a plain useState hook is STRICT.
        classification: 'strict',
        file: 'apps/web/app/utils/useCounter.ts',
        name: 'judges a use* export under app/utils by its call surface',
        source:
          "import {useState} from 'react';\n" +
          'export const useCounter = () => {\n' +
          '  const [n, setN] = useState(0);\n' +
          '  return {n, inc: () => setN((v) => v + 1)};\n};\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/hooks/useBattery.ts',
        name: 'classifies a hook calling a DOM API absent from the allowlist EMERGENT',
        reasons: [/unknown DOM API|allowlist/i],
        source:
          'export const useBattery = () => {\n' +
          '  return globalThis.navigator.getBattery();\n};\n',
      },
    ]);
  });

  describe('condition 4: no public async I/O export', () => {
    eachSourceCase([
      {
        classification: 'emergent',
        file: 'apps/web/app/services/example/load.ts',
        name: 'classifies a public async export wrapping fetch EMERGENT',
        source:
          'export const load = async (url: string): Promise<Response> =>\n' +
          '  fetch(url);\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/services/example/sleep.ts',
        name: 'classifies a public async setTimeout-as-sleep export EMERGENT',
        source:
          'export const sleep = async (ms: number): Promise<void> =>\n' +
          '  new Promise((resolve) => setTimeout(resolve, ms));\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/hooks/useItems.ts',
        name: 'classifies a named hook beside an exported async fetch EMERGENT',
        reasons: [/\(fetch\)/],
        source:
          'export const useItems = () => 1;\n' +
          "export const load = async () => fetch('/x');\n",
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/hooks/useItems.ts',
        name: 'classifies a default-exported hook beside an exported async fetch EMERGENT',
        reasons: [/\(fetch\)/],
        source:
          'const useItems = () => 1;\n' +
          "export const load = async () => fetch('/x');\n" +
          'export default useItems;\n',
      },
      {
        classification: 'strict',
        file: 'apps/web/app/hooks/useDelay.ts',
        name: 'keeps a hook that only uses timers STRICT, an async one included',
        source:
          'export const useDelay = (run: () => void) => {\n  setTimeout(run, 10);\n};\n' +
          'export const useAsyncDelay = async (run: () => void) => {\n  setTimeout(run, 10);\n};\n',
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/load.ts',
        name: 'classifies a call on a ky.create() client EMERGENT',
        reasons: [/\(ky\)/],
        source:
          "import ky from 'ky';\n" +
          "const api = ky.create({prefixUrl: '/x'});\n" +
          "export const load = async () => api.post('a').json();\n",
      },
      ...['apps/web/app/utils/load.js', 'apps/web/app/utils//load.ts'].map(
        (candidatePath) => ({
          classification: 'emergent' as const,
          file: candidatePath,
          name: `classifies a call on a ky.create() client in ${candidatePath} EMERGENT`,
          reasons: [/\(ky\)/],
          source:
            "import ky from 'ky';\n" +
            'const api = ky.create({});\n' +
            "export const load = async () => api.get('a').json();\n",
        })
      ),
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/load.ts',
        name: 'classifies a call on a client extended from another client EMERGENT',
        reasons: [/\(ky\)/],
        source:
          "import http from 'ky';\n" +
          "const api = http.create({prefixUrl: '/x'});\n" +
          'const admin = api.extend({retry: 0});\n' +
          "export const load = async () => admin('a').json();\n",
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/load.ts',
        name: 'classifies a call on a client assigned after its declaration EMERGENT',
        reasons: [/\(ky\)/],
        source:
          "import {default as http} from 'ky';\n" +
          'let api: KyInstance;\n' +
          'api = http.create({}) as KyInstance;\n' +
          "export const load = async () => api.post('a').json();\n",
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/load.ts',
        name: 'classifies a non-null call on a lazily assigned client EMERGENT',
        reasons: [/\(ky\)/],
        source:
          "import ky from 'ky';\n" +
          'let api: KyInstance | undefined;\n' +
          'api ??= ky.create({});\n' +
          "export const load = async () => api!.post('a').json();\n",
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/load.ts',
        name: 'classifies a client a function assigns to a later module variable EMERGENT',
        reasons: [/\(ky\)/],
        source:
          "import ky from 'ky';\n" +
          'const connect = () => {\n  api ||= ky.create({});\n};\n' +
          'let api: KyInstance | undefined;\n' +
          "export const load = async () => api?.post('a').json();\n",
      },
      ...[
        {
          name: 'classifies a call on a function-local alias of a client EMERGENT',
          source:
            'const client = ky.create({});\n' +
            "export const load = async () => {\n  const api = client;\n  return api.get('a').json();\n};\n",
        },
        {
          name: 'classifies a module variable given a function-local client EMERGENT',
          source:
            'let api: KyInstance;\n' +
            'const connect = () => {\n  const client = ky.create({});\n  api = client;\n};\n' +
            "export const load = async () => api.get('a').json();\n",
        },
        {
          name: 'classifies a client aliased above its own assignment EMERGENT',
          source:
            'export const load = async () => {\n  const api = client;\n  return api.get(1);\n};\n' +
            'const client = ky.create({});\n',
        },
      ].map(({name, source}) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/load.ts',
        name,
        reasons: [/\(ky\)/],
        source: `import ky from 'ky';\n${source}`,
      })),
      ...[
        [
          'a destructured parameter',
          '({api}: Box) => {\n  api = ky.create({});\n}',
        ],
        [
          'a destructured variable',
          '(box: Box) => {\n  let {api} = box;\n  api = ky.create({});\n}',
        ],
        [
          'a for variable',
          '() => {\n  for (let api; ; ) {\n    api = ky.create({});\n  }\n}',
        ],
        [
          'a catch binding',
          '() => {\n  try {\n    go();\n  } catch (api) {\n    api = ky.create({});\n  }\n}',
        ],
      ].map(([binding, build]) => ({
        classification: 'strict' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `keeps a module variable STRICT when only ${binding} of its name gets a client`,
        source:
          "import ky from 'ky';\n" +
          'const api: Store = makeStore();\n' +
          `const build = ${build};\n` +
          'export const run = async () => api.read();\n',
      })),
      {
        classification: 'strict',
        file: 'apps/web/app/utils/load.ts',
        name: 'keeps a name bound to a client only inside a function STRICT elsewhere',
        source:
          "import ky from 'ky';\n" +
          'const build = () => {\n  const client = ky.create({});\n  let other;\n  other = ky.create({});\n  return [client, other];\n};\n' +
          'export const run = async (client: Store, other: Store) =>\n' +
          '  [client.read(), other.read()];\n',
      },
      {
        classification: 'strict',
        file: 'apps/web/app/utils/load.ts',
        name: 'keeps a module variable STRICT when only a local of its name gets a client',
        source:
          "import ky from 'ky';\n" +
          'const api: Store = makeStore();\n' +
          'const build = () => {\n  let api;\n  api = ky.create({});\n  return api;\n};\n' +
          'export const run = async () => api.read();\n',
      },
      {
        classification: 'strict',
        file: 'apps/web/app/utils/load.ts',
        name: 'keeps a create() result from anything but Ky STRICT',
        source:
          "import {registry} from './registry';\n" +
          'const api = registry.create({});\n' +
          "export const load = async () => api.post('a');\n",
      },
      {
        classification: 'strict',
        file: 'apps/web/app/utils/useViewport.ts',
        name: 'keeps a DOM-host chain behind a non-null assertion out of the call surface',
        source:
          'export const useViewport = (run: () => void) => {\n' +
          "  window.visualViewport!.addEventListener('scroll', run);\n};\n",
      },
      ...[
        ['an untyped parameter', 'async (ky) => ky.get(1)'],
        ['a parameter of an unrelated type', 'async (ky: Store) => ky.get(1)'],
        ['a parameter of an imported type', 'async (ky: Client) => ky.get(1)'],
        ['a destructured parameter', 'async ({ky}) => ky.get(1)'],
        [
          'a destructured parameter of a wrapped type',
          'async ({ky}: Readonly<{ky: KyInstance}>) => ky.get(1)',
        ],
        [
          'a contextually typed parameter',
          'async ({ky}) => ky.get(1)',
          ': Loader',
        ],
        ['a callback parameter', 'async () => withClient((ky) => ky.get(1))'],
        [
          'a local of an unrelated type',
          'async () => {\n  const ky: Store = makeStore();\n  return ky.get(1);\n}',
        ],
        [
          'a local of an inline import type',
          "async () => {\n  let ky: typeof import('ky').default;\n  ky ??= await connect();\n  return ky.get(1);\n}",
        ],
      ].map(([binding, load, annotation = '']) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `classifies a call on ${binding} named ky EMERGENT`,
        reasons: [/\(ky\)/],
        source:
          "import type {KyInstance} from 'ky';\n" +
          "import {connect, makeStore, withClient} from './http';\n" +
          "import type {Client, Store} from './http';\n" +
          'type Loader = (context: {ky: KyInstance}) => Promise<unknown>;\n' +
          `export const load${annotation} = ${load};\n`,
      })),
      ...[
        [
          'a parameter defaulting to a client',
          'async (client = api) => client',
        ],
        ['a ky parameter defaulting to a client', 'async (ky = api) => ky'],
        [
          'a destructured default client',
          'async ({client = api}: Box) => client',
        ],
        ['an inline ??= receiver', 'async () => (cached ??= api)'],
        ['an inline = receiver', 'async () => (cached = api)'],
      ].map(([form, head]) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `classifies a call on ${form} EMERGENT`,
        reasons: [/\(ky\)/],
        source:
          "import http from 'ky';\n" +
          'const api = http.create({});\n' +
          'let cached;\n' +
          `export const load = ${head}.get('a').json();\n`,
      })),
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/load.ts',
        name: 'classifies a variable given an assigned client EMERGENT',
        reasons: [/\(ky\)/],
        source:
          "import http from 'ky';\n" +
          'let cached;\n' +
          'const api = (cached ??= http.create({}));\n' +
          "export const load = async () => api.get('a').json();\n",
      },
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/load.ts',
        name: 'classifies a call on an undeclared ky EMERGENT',
        reasons: [/\(ky\)/],
        source: "export const load = async () => ky.get('a').json();\n",
      },
      ...[
        ['a cast client', "(api as KyInstance).get('a')"],
        ['a satisfies client', "(api satisfies KyInstance).get('a')"],
        ['a parenthesized client', "(api).get('a')"],
        ['an angle-bracket cast client', "(<KyInstance>api).get('a')"],
      ].map(([callee, call]) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `classifies a call on ${callee} EMERGENT`,
        reasons: [/\(ky\)/],
        source:
          "import http from 'ky';\n" +
          'const api = http.create({});\n' +
          `export const load = async () => ${call}.json();\n`,
      })),
      ...[
        [
          'an arrow function with a concise body',
          'const client = () => http.create({});',
          'client()',
        ],
        [
          'a function declaration',
          'function client() {\n  if (isServer) {\n    return http.create({});\n  }\n  return other;\n}',
          'client()',
        ],
        [
          'an aliased function expression',
          'const build = function () {\n  return http;\n};\nconst client = build;',
          'client()',
        ],
        [
          'an async function',
          'const client = async () => http.create({});',
          '(await client())',
        ],
      ].map(([form, declaration, receiver]) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `classifies a call on a client returned by ${form} EMERGENT`,
        reasons: [/\(ky\)/],
        source:
          "import http from 'ky';\n" +
          `${declaration}\n` +
          `export const load = async () => ${receiver}.get('a').json();\n`,
      })),
      {
        classification: 'strict',
        file: 'apps/web/app/utils/load.ts',
        name: 'keeps a function STRICT when only a function nested in it returns a client',
        source:
          "import http from 'ky';\n" +
          'const build = () => {\n  const unused = () => http.create({});\n  return makeStore(unused);\n};\n' +
          'export const run = async () => build().read();\n',
      },
      ...[
        ['a conditional', 'isServer ? http.create({}) : other'],
        ['a conditional else branch', 'isServer ? other : http.create({})'],
        ['a ?? fallback', 'injected ?? http.create({})'],
        ['a || fallback', 'http.create({}) || injected'],
        ['a && guard', 'enabled && http.create({})'],
      ].map(([form, value]) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `classifies a client chosen by ${form} EMERGENT`,
        reasons: [/\(ky\)/],
        source:
          "import http from 'ky';\n" +
          `const api = ${value};\n` +
          "export const load = async () => api.get('x').json();\n",
      })),
      ...[
        {
          form: 'an inline fallback receiver',
          source:
            "import http from 'ky';\nconst api = http.create({});\n" +
            "export const load = async (client?: KyInstance) => (client ?? api).get('a').json();\n",
        },
        {
          form: 'a client assigned by &&=',
          source:
            "import http from 'ky';\nlet api: KyInstance | boolean = true;\napi &&= http.create({});\n" +
            "export const load = async () => api.get('a').json();\n",
        },
        {
          form: 'a ky from a dynamic import',
          source:
            "export const load = async () => {\n  const ky = (await import('ky')).default;\n  return ky.get('a').json();\n};\n",
        },
      ].map(({form, source}) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `classifies a call on ${form} EMERGENT`,
        reasons: [/\(ky\)/],
        source,
      })),
    ]);
  });

  describe('condition 4: every export form with every call form', () => {
    const exportForms: [string, (body: string) => string][] = [
      ['export const', (body) => `export const load = ${body};`],
      ['export {name}', (body) => `const load = ${body};\nexport {load};`],
      [
        'export {name} of a function declaration',
        (body) =>
          `async function load() { return (${body})(); }\nexport {load};`,
      ],
      [
        'export {name as other}',
        (body) => `const load = ${body};\nexport {load as fetchAll};`,
      ],
      [
        'export {name as default}',
        (body) => `const load = ${body};\nexport {load as default};`,
      ],
      [
        'export {use* name as other}',
        (body) => `const useLoad = ${body};\nexport {useLoad as load};`,
      ],
      [
        'export default name',
        (body) => `const load = ${body};\nexport default load;`,
      ],
      [
        'export default name of a function declaration',
        (body) =>
          `async function load() { return (${body})(); }\nexport default load;`,
      ],
      ['export default arrow', (body) => `export default ${body};`],
    ];
    const callForms: [string, string, string][] = [
      ['fetch', "async () => fetch('/x')", 'fetch'],
      ['window.fetch', "async () => window.fetch('/x')", 'fetch'],
      ['globalThis.fetch', "async () => globalThis.fetch('/x')", 'fetch'],
      ...['setTimeout', 'window.setTimeout', 'globalThis.setTimeout'].map(
        (callee): [string, string, string] => [
          callee,
          `async () => new Promise((resolve) => ${callee}(resolve, 1))`,
          'setTimeout-as-sleep',
        ]
      ),
    ];

    eachSourceCase(
      exportForms.flatMap(([exportForm, declare]) =>
        callForms.map(([callForm, body, io]) => ({
          classification: 'emergent' as const,
          file: 'apps/web/app/utils/load.ts',
          name: `classifies ${exportForm} calling ${callForm} EMERGENT`,
          reasons: [new RegExp(String.raw`\(${io}\)`)],
          source: `${declare(body)}\n`,
        }))
      )
    );

    eachSourceCase(
      [
        [
          'a parenthesized export default',
          "export default (async () => fetch('/x'));",
        ],
        [
          'a satisfies export default',
          "export default (async () => fetch('/x')) satisfies Loader;",
        ],
        [
          'a cast export const',
          "export const load = (async () => fetch('/x')) as Loader;",
        ],
        [
          'a cast fetch callee',
          "export const load = async () => (fetch as typeof fetch)('/x');",
        ],
        [
          'a cast window receiver',
          "export const load = async () => (window as Window).fetch('/x');",
        ],
        [
          'a bracket access on window',
          "export const load = async () => window['fetch']('/x');",
        ],
      ].map(([form, source]) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `classifies ${form} EMERGENT`,
        reasons: [/\(fetch\)/],
        source: `${source}\n`,
      }))
    );

    const timerHook = 'async (run: () => void) => { setTimeout(run, 10); }';

    eachSourceCase(
      [
        [
          'export {use* name}',
          `const useDelay = ${timerHook};\nexport {useDelay};`,
        ],
        [
          'export {use* name as default}',
          `const useDelay = ${timerHook};\nexport {useDelay as default};`,
        ],
        [
          'export default use* name',
          `const useDelay = ${timerHook};\nexport default useDelay;`,
        ],
        [
          'export {name as use* name}',
          `const delay = ${timerHook};\nexport {delay as useDelay};`,
        ],
        [
          'export {use* name as other} of a timer-only hook',
          `const useDelay = ${timerHook};\nexport {useDelay as delay};`,
        ],
        [
          'export default of a parenthesized use* function expression',
          'export default (async function useDelay(run: () => void) { setTimeout(run, 10); });',
        ],
        [
          'a type-only export of a use* name',
          "import {useNavigate} from 'react-router';\nconst useGoHome = () => useNavigate();\nexport type {useGoHome};",
        ],
        [
          'a type-only export specifier of a use* name',
          "import {useNavigate} from 'react-router';\nconst useGoHome = () => useNavigate();\nexport {type useGoHome};",
        ],
        [
          'no export',
          "const load = async () => fetch('/x');\nexport const size = 1;",
        ],
        ['a re-export', "export {load} from './load';"],
        [
          'a type-only export list',
          "const load = async () => fetch('/x');\nexport type {load};",
        ],
        [
          'a type-only export specifier',
          "const load = async () => fetch('/x');\nexport {type load};",
        ],
        [
          'a re-export beside a local of the same name',
          "const load = async () => fetch('/x');\nexport {load} from './load';",
        ],
        [
          'an export of another binding than a local async function',
          "const size = 1;\nconst wrap = () => { const size = async () => fetch('/x'); };\nexport {size};",
        ],
      ].map(([form, source]) => ({
        classification: 'strict' as const,
        file: 'apps/web/app/utils/load.ts',
        name: `keeps ${form} STRICT`,
        source: `${source}\n`,
      }))
    );

    eachSourceCase(
      [
        ['export default name', 'export default useGoHome;'],
        ['export {name}', 'export {useGoHome};'],
        ['export {name as default}', 'export {useGoHome as default};'],
        ['a parenthesized export default', 'export default (useGoHome);'],
        ['a cast export default', 'export default useGoHome as Hook;'],
        ['export {name as other}', 'export {useGoHome as goHome};'],
        [
          'a parenthesized named function expression',
          'export default (function useHome() { return useNavigate(); });',
        ],
      ].map(([form, exportStatement]) => ({
        classification: 'emergent' as const,
        file: 'apps/web/app/utils/go-home.ts',
        name: `judges a router hook under ${form} EMERGENT`,
        reasons: [/useNavigate/],
        source:
          "import {useNavigate} from 'react-router';\n" +
          'const useGoHome = () => useNavigate();\n' +
          `${exportStatement}\n`,
      }))
    );
  });

  describe('route tests', () => {
    const testSource =
      "import {expect, test} from 'vitest';\ntest('x', () => { expect(1).toBe(1); });\n";

    eachSourceCase([
      {
        classification: 'route',
        file: 'apps/web/app/route-tests/orders/tests/refuses-anonymous.test.ts',
        name: 'classifies a test in a route-tests tests folder as ROUTE with a reason',
        reasons: [/route test/],
        source: testSource,
      },
      ...[
        'apps/web/app/route-tests/orders/refuses.test.ts',
        'apps/web/app/route-tests/orders/tests/refuses.spec.ts',
        'apps/web/app/other/orders/tests/refuses.test.ts',
      ].map((candidatePath) => ({
        classification: 'emergent' as const,
        file: candidatePath,
        name: `does not classify ${candidatePath} as ROUTE`,
        source: testSource,
      })),
    ]);
  });

  describe('story files', () => {
    const STORY_REASON =
      /story file: a \*\.stories\.tsx is emergent regardless of path/;
    const pureSource = 'export const double = (n: number): number => n * 2;\n';

    eachSourceCase([
      ...[
        'apps/web/app/utils/tests/notify.stories.tsx',
        'apps/web/app/services/api/tests/client.stories.tsx',
        'apps/web/app/hooks/tests/use-thing.stories.tsx',
        'apps/web/app/components/Foo/tests/index.stories.tsx',
      ].map((storyPath) => ({
        classification: 'emergent' as const,
        file: storyPath,
        name: `classifies ${storyPath} EMERGENT with the story reason`,
        reasons: [STORY_REASON],
        source: pureSource,
      })),
      {
        classification: 'emergent',
        file: 'apps/web/app/utils/tests/pure.stories.ts',
        name: 'classifies a .stories.ts file EMERGENT',
        reasons: [STORY_REASON],
        source: pureSource,
      },
    ]);

    test('classifies a pure story under a strict-candidate folder EMERGENT while the same content in a .ts file is STRICT', () => {
      const asStory = classifySource(
        'apps/web/app/utils/tests/pure.stories.tsx',
        pureSource
      );
      const asModule = classifySource('apps/web/app/utils/pure.ts', pureSource);

      expect(asStory.classification).toBe('emergent');
      expect(asModule.classification).toBe('strict');
    });
  });

  describe('file-granularity limitation', () => {
    test('classifies a mixed pure-export/impure-constant file whole-file EMERGENT', () => {
      const result = classifySource(
        'apps/web/app/utils/mixed.ts',
        'const SEED = Math.random();\n' +
          'export const pure = (a: number, b: number): number => a + b;\n' +
          'export const tainted = (): number => SEED;\n'
      );

      expect(result.classification).toBe('emergent');
    });
  });

  describe('named regression fixtures (real files on disk)', () => {
    test('classifies apps/web/app/utils/date.ts EMERGENT (default-param new Date())', () => {
      const result = classifyFile('apps/web/app/utils/date.ts');

      expect(result.classification).toBe('emergent');
    });

    test('classifies apps/web/app/utils/string.ts STRICT (pure string helpers)', () => {
      const result = classifyFile('apps/web/app/utils/string.ts');

      expect(result.classification).toBe('strict');
    });
  });

  describe('package scope (descriptor-driven candidate globs)', () => {
    const PURE =
      'export const add = (a: number, b: number): number => a + b;\n';

    test('classifies the same pure file at the unmoved root path EMERGENT, naming the descriptor prefixes', () => {
      const result = classifySource('app/utils/example.ts', PURE);

      expect(result.classification).toBe('emergent');
      expect(result.reasons.join(' ')).toContain(
        'path not in apps/web/app/utils/**'
      );
      expect(result.reasons.join(' ')).not.toContain('path not in app/utils');
    });

    const run = (cwd: string, target: string) =>
      spawnSync('node', [HELPER, target, '--stdin'], {
        cwd,
        encoding: 'utf8',
        env: HELPER_ENV,
        input: PURE,
      });

    const registryRows: {
      classification: string;
      files: Record<string, string>;
      name: string;
      reasonFragments: string[];
      target: string;
    }[] = [
      {
        classification: 'strict',
        files: {
          '.gaia/packages.json': '[{"name":"web","path":"."}]',
          'gaia.package.json': descriptor(['app/utils/**']),
        },
        name: "a literal path-'.' registry keeps today's layout: root app/utils is strict",
        reasonFragments: [],
        target: 'app/utils/x.ts',
      },
      {
        classification: 'emergent',
        files: {
          '.gaia/packages.json': '[{"name":"web","path":"apps/web"}]',
          'apps/web/gaia.package.json': descriptor(['nomatch/**']),
        },
        name: 'a descriptor whose strict globs match nothing classifies the same file emergent (the guard can fail)',
        reasonFragments: ['path not in apps/web/nomatch/**'],
        target: 'apps/web/app/utils/x.ts',
      },
      {
        classification: 'emergent',
        files: {'.gaia/packages.json': '[]'},
        name: 'an empty registry has no strict candidates, so a pure file classifies emergent',
        reasonFragments: [],
        target: 'apps/web/app/utils/x.ts',
      },
    ];

    test.each(registryRows.map((row) => [row.name, row] as const))(
      '%s',
      (_name, row) => {
        withTree(row.files, (cwd) => {
          const result = run(cwd, row.target);

          expect(result.status).toBe(0);
          const parsed = JSON.parse(result.stdout);

          expect(parsed.classification).toBe(row.classification);

          for (const fragment of row.reasonFragments) {
            expect(parsed.reasons.join(' ')).toContain(fragment);
          }
        });
      }
    );

    test.each(
      [
        {
          error: 'git checkout origin/main -- apps/web/gaia.package.json',
          files: {} as Record<string, string>,
          name: 'no registry and no descriptor exits 7 naming the restore step',
        },
        {
          error: /^gaia-packages: \.gaia\/packages\.json is malformed/,
          files: {'.gaia/packages.json': '{'},
          name: 'an unparseable registry exits 7 with {"error"} on stdout and classifies nothing',
        },
        {
          error: 'apps/web/gaia.package.json is missing',
          files: {'.gaia/packages.json': '[{"name":"web","path":"apps/web"}]'},
          name: 'a registered package with no descriptor exits 7 with {"error"} naming the descriptor',
        },
      ].map((row) => [row.name, row] as const)
    )('%s', (_name, row) => {
      withTree(row.files, (cwd) => {
        const result = run(cwd, 'apps/web/app/utils/x.ts');

        expect(result.status).toBe(7);
        const parsed = JSON.parse(result.stdout);

        expect(parsed.error).toMatch(row.error);
        expect(parsed.classification).toBeUndefined();
      });
    });
  });
});

describe('classify-determinism on a typescript with no parser API', () => {
  test(
    'exits 3 naming the version found and the line needed',
    {timeout: TYPESCRIPT_SPAWN_TIMEOUT + 10_000},
    () => {
      const result = runOnParserlessTypescript({
        copied: ['.gaia/scripts/classifier', '.claude/hooks/lib'],
        cwd: FIXTURE_ROOT,
        repoRoot: REPO_ROOT,
        script: '.gaia/scripts/classifier/classify-determinism.mjs',
        scriptArgs: ['apps/web/app/utils/string.ts'],
      });

      expect(result.status).toBe(3);
      expect(result.stderr).toContain('"typescript" 7.1.2 has no parser API');
      expect(result.stderr).toContain('the 6.0 line is needed');
    }
  );
});
