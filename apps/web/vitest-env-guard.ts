import type {Plugin} from 'vite';

// Storybook's Vitest plugin hands its own settings (`__STORYBOOK_URL__`,
// `__STORYBOOK_SCRIPT__`) to its global setup through `process.env`, so keys
// in that shape stay. A `.env` key in that shape would survive the restore.
const storybookOwnKey = /^__STORYBOOK_\w+__$/;

// Undoes what ran since `before` was taken: removes added keys and puts back
// changed values. It never re-adds a key that is missing now, because two
// projects resolve their configs at once: a key one hook added sits in the
// other hook's `before`, and the first hook's restore has already removed it.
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

const withRestoredEnvironment = async <Result>(
  run: () => Promise<Result>
): Promise<Result> => {
  const before = {...process.env};

  try {
    return await run();
  } finally {
    restoreProcessEnvironment(before);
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
      return withRestoredEnvironment(async () =>
        // eslint-disable-next-line unicorn/no-this-outside-of-class -- Vite calls the hook with its plugin context as `this`, and the wrapper has to pass it on
        config.apply(this, args)
      );
    },
  };
};

/**
 * Builds Storybook's Vitest plugins so nothing they write to `process.env`
 * survives, apart from Storybook's own keys. The plugin runs dotenv while it
 * loads its presets and again in its `config` hook, and dotenv assigns each
 * `.env` value whose key is unset into the main process's `process.env`, which each test worker
 * inherits.
 */
export const withoutProcessEnvironmentWrites = async (
  createPlugins: () => Promise<Plugin[]>
): Promise<Plugin[]> => {
  const plugins = await withRestoredEnvironment(createPlugins);

  return plugins.map((plugin): Plugin =>
    isPlugin(plugin) ? withRestoredConfigHook(plugin) : plugin
  );
};
