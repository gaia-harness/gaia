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
const dotenvStorybookKey = 'STORYBOOK_GAIA_ENV_GUARD_FROM_DOTENV';
const shellStorybookKey = 'STORYBOOK_GAIA_ENV_GUARD_FROM_SHELL';

type ConfigHook = (
  config: object,
  environment: {command: 'serve'; mode: string}
) => Promise<unknown>;

type LoadedConfig = typeof vitestConfig;

// Each storybook project's first plugin entry is the guarded Storybook plugin
// list, built by the config's own factory.
const collectStorybookPluginLists = (
  config: LoadedConfig
): Promise<unknown>[] =>
  (config.test?.projects ?? []).flatMap((candidate) => {
    if (
      typeof candidate !== 'object' ||
      !('test' in candidate) ||
      !String(candidate.test?.name).startsWith('storybook')
    ) {
      return [];
    }

    const [guardedPlugins] =
      'plugins' in candidate ? (candidate.plugins ?? []) : [];

    return [Promise.resolve(guardedPlugins)];
  });

// Waits out every project's factory window, so none restores the environment
// after a test has stubbed it.
const settleStorybookPlugins = async (
  config: LoadedConfig
): Promise<unknown[]> => Promise.all(collectStorybookPluginLists(config));

const findConfigHook = (plugins: unknown): ConfigHook => {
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
  beforeEach(async () => {
    await settleStorybookPlugins(vitestConfig);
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

  test('building the storybook project and resolving its config leave .env values out of process.env', async () => {
    // A fresh import runs the config's plugin factory after the fixture exists.
    vi.resetModules();
    const {default: freshConfig} = await import('../vitest.config.ts');
    const [plugins] = await settleStorybookPlugins(freshConfig);

    expect(Object.hasOwn(process.env, canaryKey)).toBe(false);

    await findConfigHook(plugins)({}, {command: 'serve', mode: 'test'});

    expect(Object.hasOwn(process.env, canaryKey)).toBe(false);
  });

  test('the unguarded Storybook plugin does load the fixture into process.env', async () => {
    const unguarded = await storybookTest({
      configDir: '.storybook',
    });
    const configHook = findConfigHook(unguarded);

    await configHook({}, {command: 'serve', mode: 'test'});

    expect(process.env[canaryKey]).toBe('leaked');
  });
});

const doNothing = (): void => {};

// A promise a test opens by hand, to order two windows.
const createGate = (): {open: () => void; opened: Promise<unknown>} => {
  let open: () => void = doNothing;
  const opened = new Promise((resolve) => {
    open = () => {
      resolve(undefined);
    };
  });

  return {open, opened};
};

describe('overlapping guarded windows', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test('a window opened after another one wrote a .env value does not keep it', async () => {
    vi.stubEnv(canaryKey, undefined);

    const firstWrote = createGate();
    const firstDone = createGate();

    const first = withoutProcessEnvironmentWrites(async () => {
      process.env[canaryKey] = 'leaked';
      firstWrote.open();
      await firstDone.opened;

      return [];
    });

    await firstWrote.opened;

    // Opens while the first window's write is live, and writes again after
    // the first window closes, as a second dotenv load does.
    const second = withoutProcessEnvironmentWrites(async () => {
      firstDone.open();
      await first;
      process.env[canaryKey] = 'leaked';

      return [];
    });

    await Promise.all([first, second]);

    expect(Object.hasOwn(process.env, canaryKey)).toBe(false);
  });

  test('the config hook drops STORYBOOK_ keys the .env file added and keeps the shell value of the ones the shell holds', async () => {
    vi.stubEnv(shellStorybookKey, 'shell');
    vi.stubEnv(dotenvStorybookKey, undefined);

    const [plugin] = await withoutProcessEnvironmentWrites(async () => [
      {
        config: async () => {
          process.env[dotenvStorybookKey] = 'leaked';

          return {
            test: {
              env: {
                [dotenvStorybookKey]: 'leaked',
                [shellStorybookKey]: 'leaked',
                VITEST_STORYBOOK: 'false',
              },
            },
          };
        },
        name: 'fake-storybook-plugin',
      },
    ]);
    const configHook = findConfigHook([
      {...plugin, name: 'vite-plugin-storybook-test'},
    ]);

    const configHookResult = (await configHook(
      {},
      {command: 'serve', mode: 'test'}
    )) as {
      test: {env: Record<string, string>};
    };

    expect(configHookResult.test.env).toEqual({
      [shellStorybookKey]: 'shell',
      VITEST_STORYBOOK: 'false',
    });
  });

  test.each([
    ['a function hook', (run: () => void) => run],
    [
      'an ordered handler hook',
      (run: () => void) => ({handler: run, order: 'pre'}),
    ],
  ] as const)(
    'the transformIndexHtml hook given as %s does not keep what it writes to process.env',
    async (_name, buildHook) => {
      vi.stubEnv(canaryKey, undefined);

      const [plugin] = await withoutProcessEnvironmentWrites(async () => [
        {
          name: 'fake-storybook-plugin',
          transformIndexHtml: buildHook(() => {
            process.env[canaryKey] = 'leaked';
          }) as never,
        },
      ]);
      const hook =
        typeof plugin.transformIndexHtml === 'function' ?
          plugin.transformIndexHtml
        : plugin.transformIndexHtml?.handler;

      await (hook as unknown as () => Promise<unknown>).call({});

      expect(Object.hasOwn(process.env, canaryKey)).toBe(false);
    }
  );

  test('a __STORYBOOK_*__ key written inside a guarded window survives while an ordinary key is restored', async () => {
    const storybookOwnKey = '__STORYBOOK_GAIA_ENV_GUARD_OWN__';

    vi.stubEnv(storybookOwnKey, undefined);
    vi.stubEnv(canaryKey, undefined);

    await withoutProcessEnvironmentWrites(async () => {
      process.env[storybookOwnKey] = 'kept';
      process.env[canaryKey] = 'leaked';

      return [];
    });

    expect(process.env[storybookOwnKey]).toBe('kept');
    expect(Object.hasOwn(process.env, canaryKey)).toBe(false);
  });
});
