import type {KnipConfig} from 'knip';

export default {
  // The audit floor's tape builder and scorer run by hand through tsx.
  entry: [
    'src/**/*.test.ts',
    'src/audit-floor/build-tapes.ts',
    'src/audit-floor/replay-cli.ts',
  ],
  // The CSF story repair tests resolve storybook from apps/web at runtime and
  // skip their indexer checks when the frontend is not installed, so the CLI
  // never declares it.
  ignoreDependencies: ['storybook'],
  // The value-set scope test creates a FIFO with mkfifo to prove a special
  // file is skipped. The audit publish-order test runs the real jq, so the
  // filter under test is the driver's own; jq is a system tool, not a package.
  ignoreBinaries: ['jq', 'mkfifo'],
  project: ['src/**/*.ts', 'test-fixtures/**'],
} satisfies KnipConfig;
