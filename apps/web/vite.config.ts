import {reactRouter} from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import {msw} from 'msw/vite';
import {defineConfig} from 'vite';
import {fileURLToPath} from 'node:url';
import {devPortsPlugin} from './dev-ports-vite-plugin.ts';
import {resolveDevPorts, resolveSiteUrl} from './dev-ports.ts';
import {reactCompiler} from './react-compiler.config.ts';
import {mswSeedPlugin} from './test/msw-seed/plugin.ts';

const packageDirectory = fileURLToPath(new URL('.', import.meta.url));

// The SSR app reads SITE_URL from process.env, and React Router's env loading
// lets an existing value win, so set it here, before any plugin loads env, to
// this tree's port-file value. A shell export is left alone.
const portResolution = resolveDevPorts(packageDirectory);

if (portResolution.kind === 'resolved') {
  const siteUrl = resolveSiteUrl({
    exportedSiteUrl: process.env.SITE_URL,
    ports: portResolution.ports,
  });

  if (siteUrl !== undefined) process.env.SITE_URL = siteUrl;
}

// Open the browser only when a person runs `pnpm dev` in a terminal. Tools that
// spawn the dev server (Playwright, agents, CI) pipe stdout, so they get no tab.
const canOpenBrowser = process.stdout.isTTY && !process.env.CI;

export default defineConfig({
  build: {
    emptyOutDir: true,
    sourcemap: true,
  },
  optimizeDeps: {
    // `date-fns` is here because mocks build their dates with test/utils.ts.
    include: [
      '@faker-js/faker',
      '@msw/data',
      'cn',
      'date-fns',
      'i18next',
      'ky',
      'lodash-es',
      'msw',
      'msw/browser',
      'msw/experimental',
      'msw/http',
      'msw/utils/passthrough',
      'query-string',
      'react-i18next',
      'remix-i18next',
      'remix-toast',
      'zod',
    ],
  },
  plugins: [
    tailwindcss(),
    devPortsPlugin(packageDirectory),
    reactRouter(),
    reactCompiler,
    msw(),
    mswSeedPlugin(),
  ],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    open: canOpenBrowser,
    watch: {ignored: ['**/.playwright/output/**']},
  },
});
