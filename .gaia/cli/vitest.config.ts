import {defineConfig} from 'vitest/config';

export default defineConfig({
  test: {
    include: ['./src/**/*.test.{ts,tsx}', './test-fixtures/**/*.test.{ts,tsx}'],
    // Suppresses git's background auto-maintenance for every git subprocess the
    // run spawns. Its own docblock carries the rationale, and
    // `src/util/git-maintenance-env.test.ts` proves it reaches git.
    setupFiles: ['./src/util/git-maintenance-env.ts'],
    // Vitest otherwise hides a passing test's console output when an agent
    // runs it.
    silent: false,
    // Many tests run real git, and one that takes a second alone can take over
    // five on a loaded machine.
    testTimeout: 30_000,
  },
});
