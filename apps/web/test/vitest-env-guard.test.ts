import type {Plugin} from 'vite';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import vitestConfig from '../vitest.config.ts';

// Storybook's dotenv reads `.env.<NODE_ENV>` beside `.env`. A NODE_ENV no
// real run uses points it at a fixture file holding only the canary, so the
// test sees a `.env` load in CI too, where no `.env` exists.
const fixtureNodeEnvironment = 'vitest-env-guard-fixture';
const fixtureFile = path.resolve(
  import.meta.dirname,
  '..',
  `.env.${fixtureNodeEnvironment}`
);
const canaryKey = 'GAIA_VITEST_ENV_GUARD_CANARY';

type ConfigHook = (
  config: object,
  environment: {command: 'serve'; mode: string}
) => Promise<unknown>;

type LoadedConfig = typeof vitestConfig;

// The storybook project's first plugin entry is the guarded Storybook plugin
// list, built by the config's own factory.
const storybookPlugins = async (config: LoadedConfig): Promise<unknown> => {
  const project = (config.test?.projects ?? []).find(
    (candidate) =>
      typeof candidate === 'object' &&
      'test' in candidate &&
      candidate.test?.name === 'storybook'
  );
  const [guardedPlugins] =
    project && typeof project === 'object' && 'plugins' in project ?
      (project.plugins ?? [])
    : [];

  return guardedPlugins;
};

// Its `config` hook is the one that loads `.env`.
const storybookConfigHook = async (): Promise<ConfigHook> => {
  const plugins = await storybookPlugins(vitestConfig);
  const plugin =
    Array.isArray(plugins) ?
      (plugins as (Plugin | undefined)[]).find(
        (candidate) => candidate?.name === 'vite-plugin-storybook-test'
      )
    : undefined;

  if (typeof plugin?.config !== 'function') {
    throw new TypeError('the storybook project has no Storybook config hook');
  }

  // The hook reads nothing from `this`, so a bare context stands in for Vite's.
  return plugin.config.bind({} as never) as ConfigHook;
};

describe('the Storybook plugin and .env', () => {
  beforeEach(() => {
    writeFileSync(fixtureFile, `${canaryKey}=leaked\n`);
    // Stubbing NODE_ENV and the keys this test makes the plugin write records
    // their values, so a leak from a failing run is undone too.
    vi.stubEnv('NODE_ENV', fixtureNodeEnvironment);
    vi.stubEnv('BUILD_TARGET', process.env.BUILD_TARGET);
    vi.stubEnv(canaryKey, undefined);
  });

  afterEach(() => {
    rmSync(fixtureFile, {force: true});
    vi.unstubAllEnvs();
  });

  test('the storybook project resolving its config leaves .env values out of process.env', async () => {
    const config = await storybookConfigHook();

    await config({}, {command: 'serve', mode: 'test'});

    expect(Object.hasOwn(process.env, canaryKey)).toBe(false);
  });

  test('building the plugins leaves .env values out of process.env', async () => {
    // A fresh import runs the config's plugin factory after the fixture exists.
    vi.resetModules();
    const {default: freshConfig} = await import('../vitest.config.ts');

    await storybookPlugins(freshConfig);

    expect(Object.hasOwn(process.env, canaryKey)).toBe(false);
  });
});
