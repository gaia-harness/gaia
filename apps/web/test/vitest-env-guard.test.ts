import {storybookTest} from '@storybook/addon-vitest/vitest-plugin';
import type {Plugin} from 'vite';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {withoutProcessEnvironmentWrites} from '../vitest-env-guard.ts';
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

// The storybook project's first plugin entry is the guarded Storybook plugin
// list; its `config` hook is the one that loads `.env`.
const storybookConfigHook = async (): Promise<ConfigHook> => {
  const project = (vitestConfig.test?.projects ?? []).find(
    (candidate) =>
      typeof candidate === 'object' &&
      'test' in candidate &&
      candidate.test?.name === 'storybook'
  );
  const [guardedPlugins] =
    project && typeof project === 'object' && 'plugins' in project ?
      (project.plugins ?? [])
    : [];
  const plugins: unknown = await guardedPlugins;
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
    // Stubbing each key the plugin may write records its value, so a leak
    // from a failing run is undone too.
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
    await withoutProcessEnvironmentWrites(async () =>
      storybookTest({configDir: '.storybook'})
    );

    expect(Object.hasOwn(process.env, canaryKey)).toBe(false);
  });
});
