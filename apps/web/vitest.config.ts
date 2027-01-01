/// <reference types="vitest" />
/// <reference types="vite/client" />

import {storybookTest} from '@storybook/addon-vitest/vitest-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {playwright} from '@vitest/browser-playwright';
import {defineConfig} from 'vitest/config';
import type {BrowserConfigOptions} from 'vitest/node';
import {availableParallelism} from 'node:os';
import {nodeTestExclude, nodeTestInclude} from './node-test-globs.mjs';
import {
  isReactCompilerEnabled,
  reactCompiler,
} from './react-compiler.config.ts';
import {withoutProcessEnvironmentWrites} from './vitest-env-guard.ts';

// A file's first test or story pays its cold import (transform and module
// graph), well under a second on an idle machine but past the 5s and 15s
// defaults when a pre-commit run shares the CPU. The cost is fixed, so
// headroom fits; a hung test still fails within this bound.
const coldImportTestTimeout = 30_000;

// The node and browser pools run at the same time and each takes the whole
// worker budget, so the run-mode default (cores minus one) runs about twice
// as many workers as cores and stalls stories past their timeout on slower
// cores, even with the machine otherwise idle. Half the cores each keeps the
// total at or under the core count. The 12 keeps the browser page ceiling
// Vitest applies on its own only when maxWorkers is unset. On a standard
// GitHub-hosted 4-vCPU Linux runner, the default was measured not to stall
// stories and halving gained nothing; other machines at four cores or
// fewer were not measured.
const maxUncappedCores = 4;
const cores = availableParallelism();
const workersPerPool =
  cores > maxUncappedCores ? Math.min(12, Math.floor(cores / 2)) : undefined;

const ignoreWarnings = ['React DevTools', 'React Router Future Flag Warning'];

// The viewport matches the `Desktop Chrome` device the Playwright story specs
// use, so a story is judged at the same size by both.
// Each browser project names its one instance: two projects on the same
// browser need distinct instance names or Vitest refuses to start.
const createBrowserOptions = (instanceName: string): BrowserConfigOptions => ({
  enabled: true,
  headless: true,
  instances: [{browser: 'chromium', name: instanceName}],
  provider: playwright({
    // Animated stories are asserted and scanned in their settled state.
    contextOptions: {reducedMotion: 'reduce'},
  }),
  viewport: {height: 720, width: 1280},
});

// Each storybook project needs its own plugin instance.
const createStorybookProject = (
  name: string,
  {
    initialGlobals,
    setupFiles = [],
  }: {initialGlobals?: Record<string, unknown>; setupFiles?: string[]} = {}
) => ({
  plugins: [
    withoutProcessEnvironmentWrites(async () =>
      storybookTest({configDir: '.storybook', initialGlobals})
    ),
    tailwindcss(),
    reactCompiler,
  ],
  test: {
    browser: createBrowserOptions(name),
    name,
    // Last, so it drops the warnings a story declares before another setup
    // file's console wrapper records them.
    setupFiles: [...setupFiles, './test/setup.storybook.ts'],
    testTimeout: coldImportTestTimeout,
  },
});

// The suite deliberately does not read `.env`. Workers inherit the shell's own
// `process.env`, and `test/setup.ts` supplies defaults for the keys
// `app/env.server.ts` requires, so a test sees the same environment locally as
// it does in CI, where `.env` is gitignored and absent. Loading `.env` here
// would instead put every value in it, `SESSION_SECRET` included, in reach of
// every test file and every transitive dependency loaded in this process.
// The Storybook plugin loads it anyway, while it builds its plugins, in its
// `config` hook, and in its `transformIndexHtml` hook, so each storybook
// project wraps the plugin to undo all three loads.
//
// Projects inherit this root, so plugins live only on the project that needs
// them: a root plugin would register twice on any project that lists it too.
export default defineConfig({
  define: {
    REACT_COMPILER_ENABLED: JSON.stringify(isReactCompilerEnabled),
  },
  // A package Vite first meets while a story or browser test runs makes it
  // re-bundle and reload the page under every running test. Vite scans the test
  // files only on a cold cache, so on a warm one the first run after a service
  // is scaffolded can be the first to load `ky` or a mock package.
  optimizeDeps: {
    include: [
      '@faker-js/faker',
      '@msw/data',
      'date-fns',
      'i18next',
      'ky',
      'msw',
      'msw-storybook-addon',
      'msw/browser',
      'msw/http',
      'zod',
    ],
  },
  resolve: {
    conditions: ['module-sync'],
    tsconfigPaths: true,
  },
  test: {
    coverage: {
      exclude: [
        '**/node_modules/**',
        '**/public/**',
        '**/.{idea,git,cache,output,temp}/**',
        '**/{playwright,react-router,vite,vitest}.config.*',
        '.{playwright,storybook}/**/*',
        'app/{languages,routes,sessions.server,state,types}/**/*',
        'app/{entry.client,entry.server,env.server,i18n,root}.*',
        'app/services/api/index.ts',
        'app/services/**/{parsers,queries,requests,state,types,urls}.*',
        'app/utils/http.server.ts',
        'app/**/{state,tests}/*',
        'test/**/*',
      ],
      provider: 'v8',
    },
    // Vitest matches these against absolute paths, so each pattern needs a
    // leading `**/`. A file pattern takes no trailing `/**`, which picomatch
    // matches against the file itself for some patterns but not others.
    forceRerunTriggers: [
      '**/package.json',
      '**/{vitest,vite}.config.*',
      '**/.storybook/**',
      '**/test/setup{,.browser,.story-dark,.storybook}.ts',
    ],
    maxWorkers: workersPerPool,
    onConsoleLog: (message) => {
      if (ignoreWarnings.some((warning) => message.includes(warning))) {
        return false;
      }
    },
    projects: [
      {
        test: {
          environment: 'node',
          exclude: nodeTestExclude,
          globals: true,
          include: nodeTestInclude,
          name: 'node',
          setupFiles: ['./test/setup.ts'],
          testTimeout: coldImportTestTimeout,
        },
      },
      {
        plugins: [react(), tailwindcss(), reactCompiler],
        // The root's `module-sync` condition replaces Vite's default client
        // conditions, so without `browser` msw resolves its Node interceptors.
        resolve: {conditions: ['browser']},
        test: {
          browser: createBrowserOptions('browser'),
          globals: true,
          include: [
            'app/**/*.test.tsx',
            'app/**/hooks/**/*.test.ts',
            'test/**/*.test.tsx',
          ],
          name: 'browser',
          setupFiles: ['./test/setup.browser.ts'],
          testTimeout: coldImportTestTimeout,
        },
      },
      createStorybookProject('storybook'),
      // The same stories again in the dark theme, so a dark-only failure (a
      // token with too little contrast, a missing `dark:` variant) fails here
      // like a light one. The theme global is what the Chromatic dark mode
      // sets; the setup file adds the checks axe cannot make.
      createStorybookProject('storybook-dark', {
        initialGlobals: {theme: 'dark'},
        setupFiles: ['./test/setup.story-dark.ts'],
      }),
    ],
    // Vitest hides a passing test's console output when an agent runs it, and
    // the warnings in it are for Claude to fix.
    silent: false,
  },
});
