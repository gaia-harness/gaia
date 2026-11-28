import type {Plugin} from 'vite';

// Storybook's Vitest plugin hands its own settings (`__STORYBOOK_URL__`,
// `__STORYBOOK_SCRIPT__`) to its global setup through `process.env`, so keys
// in that shape stay. A `.env` key in that shape would survive the restore.
const storybookOwnKey = /^__STORYBOOK_\w+__$/;

// Undoes what ran since `before` was taken: removes added keys and puts back
// changed values. A window is open while the plugins build, while they resolve
// their config, and during each story page load. It reverts every process env
// change made while a window is open, not only Storybook's, so any other write
// made inside one (a custom browser command, say) is undone too. That is safe
// only because nothing else in this repo writes `process.env` then.
const restoreProcessEnvironment = (before: NodeJS.ProcessEnv): void => {
  const written = Object.keys(process.env).filter(
    (key) => !storybookOwnKey.test(key) && process.env[key] !== before[key]
  );

  for (const key of written) {
    if (Object.hasOwn(before, key)) {
      process.env[key] = before[key];
    } else {
      delete process.env[key];
    }
  }
};

// Vitest resolves the inline projects concurrently, so guarded windows
// overlap. One snapshot, taken when the first window opens and restored when
// the last one closes, keeps a window that opens mid-load from snapshotting a
// dotenv value and then keeping it.
let openWindows = 0;
let sharedSnapshot: NodeJS.ProcessEnv = {};

const withRestoredEnvironment = async <Result>(
  run: (before: NodeJS.ProcessEnv) => Promise<Result>
): Promise<Result> => {
  if (openWindows === 0) {
    sharedSnapshot = {...process.env};
  }

  openWindows += 1;

  try {
    return await run(sharedSnapshot);
  } finally {
    openWindows -= 1;

    if (openWindows === 0) {
      restoreProcessEnvironment(sharedSnapshot);
    }
  }
};

// The config hook returns the dotenv-sourced `STORYBOOK_` keys in `test.env`,
// which would reach every story test. A key the shell already held keeps the
// shell's value, because Storybook lets a `.env` value override it.
const dropDotenvStorybookKeys = (
  configHookResult: unknown,
  before: NodeJS.ProcessEnv
): void => {
  const testEnvironment = (
    configHookResult as undefined | {test?: {env?: Record<string, unknown>}}
  )?.test?.env;

  if (!testEnvironment) {
    return;
  }

  const storybookKeys = Object.keys(testEnvironment).filter((key) =>
    key.startsWith('STORYBOOK_')
  );

  for (const key of storybookKeys) {
    if (Object.hasOwn(before, key)) {
      testEnvironment[key] = before[key];
    } else {
      delete testEnvironment[key];
    }
  }
};

// Storybook's plugin list holds a falsy entry where an optional plugin is off,
// whatever its declared type says.
const isPlugin = (option: unknown): option is Plugin =>
  !!option && typeof option === 'object' && !Array.isArray(option);

const withRestoredConfigHook = (plugin: Plugin): Plugin => {
  const {config} = plugin;

  if (typeof config !== 'function') {
    return plugin;
  }

  return {
    ...plugin,
    async config(...args) {
      return withRestoredEnvironment(async (before) => {
        // eslint-disable-next-line unicorn/no-this-outside-of-class -- Vite calls the hook with its plugin context as `this`, and the wrapper has to pass it on
        const configHookResult = await config.apply(this, args);

        dropDotenvStorybookKeys(configHookResult, before);

        return configHookResult;
      });
    },
  };
};

type IndexHtmlHook = (...args: unknown[]) => unknown;

// Vite accepts the hook as a function or as `{order, handler}`.
const withRestoredIndexHtmlHook = (plugin: Plugin): Plugin => {
  const {transformIndexHtml} = plugin;

  if (!transformIndexHtml) {
    return plugin;
  }

  const isFunction = typeof transformIndexHtml === 'function';
  const hook = (
    isFunction ? transformIndexHtml : (
      transformIndexHtml.handler
    )) as IndexHtmlHook;

  const guardedHook = async function guardedHook(
    this: unknown,
    ...args: unknown[]
  ): Promise<unknown> {
    // eslint-disable-next-line unicorn/no-this-outside-of-class -- Vite calls the hook with its plugin context as `this`, and the wrapper has to pass it on
    return withRestoredEnvironment(async () => hook.apply(this, args));
  };

  return {
    ...plugin,
    transformIndexHtml:
      isFunction ?
        (guardedHook as never)
      : {...transformIndexHtml, handler: guardedHook as never},
  };
};

/**
 * Builds Storybook's Vitest plugins so nothing they write to `process.env`
 * survives, apart from Storybook's own keys, and so the `test.env` their
 * config hook returns holds no `STORYBOOK_` key that came from a `.env` file.
 * The plugin runs dotenv while it loads its presets, in its `config` hook, and
 * in its `transformIndexHtml` hook, which runs each time a story page loads.
 * Dotenv assigns each `.env` value whose key is unset into the main process's
 * `process.env`, which each test worker inherits.
 */
export const withoutProcessEnvironmentWrites = async (
  createPlugins: () => Promise<Plugin[]>
): Promise<Plugin[]> => {
  const plugins = await withRestoredEnvironment(async () => createPlugins());

  return plugins.map((plugin): Plugin =>
    isPlugin(plugin) ?
      withRestoredIndexHtmlHook(withRestoredConfigHook(plugin))
    : plugin
  );
};
