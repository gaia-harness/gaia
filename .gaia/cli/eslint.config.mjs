import gaiaLint from '@gaia-harness/lint';
import {defineConfig} from 'eslint/config';

/*
 * ESLint config for the gaia CLI (@gaia-harness/cli).
 *
 * The CLI is a Node/TypeScript program (NodeNext ESM, esbuild-bundled), not a
 * React app. It consumes @gaia-harness/lint's base/testing/styleHygiene/
 * guardrails/prettier presets and OMITS the React-app-only presets (react,
 * storybook, playwright, reactRouter, betterTailwind).
 */
const lint = gaiaLint({sourceDir: 'src'});

export default defineConfig([
  ...lint.ignores(),
  ...lint.base,
  ...lint.testing,
  ...lint.styleHygiene,
  ...lint.guardrails,
  ...lint.prettier,
  {
    name: 'gaia-cli/node-context',
    rules: {
      // The CLI uses NodeNext relative '.js' imports and defines no '~' alias;
      // this rule's autofix rewrites deep imports to '~/…', which does not
      // resolve and breaks both typecheck and the esbuild bundle.
      'no-relative-import-paths/no-relative-import-paths': 'off',
      // GAIA convention: test/story files must sit in a `tests/` folder.
      // The CLI co-locates tests and uses `__tests__/`, so this fires on every
      // test file.
      'check-file/folder-match-with-fex': 'off',
      // prevent-abbreviations: extend the shared ignore list (this override
      // replaces it) with Node/CLI-idiomatic abbreviations.
      'unicorn/prevent-abbreviations': [
        'error',
        {
          ignore: [
            'acc', 'ctx', 'e2e', 'env', 'obj', 'prev', 'req', 'res',
            'dir', 'err', 'pkg', 'idx', 'doc', 'rel', 'cmd', 'msg',
            'str', 'num', 'val', 'fs', 'os', 'db', 'tmp', 'arg',
            /args/i, /fn/i, /param/i, /params/i, /props/i, /ref/i,
            /src/i, /utils/i, /dir/i, /var/i,
          ],
        },
      ],
    },
  },
  {
    // A `*-fixture.ts` module is test-support code reached only from suites, so
    // it may import the test runner. The shared preset exempts test and story
    // files by name; this extends the same reasoning to a fixture, which is the
    // same surface under a different name, and whose imports never enter the
    // esbuild bundles, built from `src/index.ts` and `src/index.maintainer.ts`.
    files: ['src/**/*-fixture.ts'],
    name: 'gaia-cli/test-fixture-modules',
    rules: {
      'import-x/no-extraneous-dependencies': 'off',
    },
  },
  {
    // testing-library targets React Testing Library; the CLI's Vitest suites
    // are Node unit tests. render-result-naming-convention false-fires on the
    // CLI's own render* helpers.
    files: ['**/*.test.ts'],
    name: 'gaia-cli/no-testing-library',
    rules: {
      'testing-library/render-result-naming-convention': 'off',
    },
  },
]);
