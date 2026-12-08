/**
 * What each audit child loads in place of the audited tree's own project
 * sources. A child starts with `--setting-sources user`, so the branch's
 * `CLAUDE.md`, `.claude/rules`, settings and hooks never reach it; it gets
 * the merge base's copies from the machinery folder instead. The child still
 * reads the audited tree's files: isolation decides which instructions and
 * hooks load, not what a child may read.
 */
import path from 'node:path';
import type {Effects} from './effects.js';

/**
 * The prefix every hook registration in `.claude/settings.json` starts with
 * (`check-hook-command-rooting.sh` enforces the form). It resolves to the
 * child's working tree, the audited branch; the rewrite points it at the
 * merge base's copy of the hooks.
 */
const HOOK_COMMAND_PREFIX =
  // eslint-disable-next-line no-template-curly-in-string -- a shell expansion inside the registered command, not a template
  '"$(git rev-parse --show-toplevel 2>/dev/null || printf %s "${CLAUDE_PROJECT_DIR:-.}")/.claude/hooks/';

/** The settings files can carry the developer's provider env, so only the owner reads them. */
const OWNER_ONLY = 0o600;

type Settings = Record<string, unknown>;

// Not step-helpers' isRecord: importing it here closes a cycle through model.ts.
const isObject = (value: unknown): value is Settings =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const parseSettings = (text: string | undefined, what: string): Settings => {
  if (text === undefined) return {};

  try {
    const parsed: unknown = JSON.parse(text);

    if (isObject(parsed)) return parsed;
  } catch {
    // Reported below with the file named.
  }

  throw new Error(`${what} is not a JSON object`);
};

// Claude Code's documented project-root spelling, with or without braces and quotes.
const PROJECT_DIR_HOOKS =
  /(")?\$\{?CLAUDE_PROJECT_DIR\}?(")?\/\.claude\/hooks\//g;

const HOOKS_SEGMENT = '.claude/hooks/';

/**
 * Points every hook registration that resolves into the audited tree at the
 * merge base's copy. A registration that still names the hooks folder once the
 * known project-root spellings are rewritten is refused: it may resolve into
 * the audited tree and run the branch's own script inside every child.
 */
const rewriteHookCommand = (command: string, hooksFolder: string): string => {
  const rewritten = command
    .replace(HOOK_COMMAND_PREFIX, `"${hooksFolder}/`)
    .replaceAll(PROJECT_DIR_HOOKS, (_match, open?: string, close?: string) =>
      open === undefined ?
        `"${hooksFolder}"/`
      : `"${hooksFolder}${close === undefined ? '' : '"'}/`
    );

  if (rewritten.split(`${hooksFolder}/`).join('').includes(HOOKS_SEGMENT)) {
    throw new Error(
      `the merge base's .claude/settings.json registers a hook this audit cannot point at the base copy: ${command}`
    );
  }

  return rewritten;
};

const rewriteHookCommands = (hooks: unknown, hooksFolder: string): unknown =>
  JSON.parse(
    JSON.stringify(hooks ?? {}, (key, value: unknown) =>
      key === 'command' && typeof value === 'string' ?
        rewriteHookCommand(value, hooksFolder)
      : value
    )
  );

const concatenateLists = (first: unknown, second: unknown): unknown => {
  if (!isObject(first) || !isObject(second)) return second ?? first;

  const merged: Settings = {...first};

  for (const [key, value] of Object.entries(second)) {
    const existing = merged[key];

    merged[key] =
      Array.isArray(existing) && Array.isArray(value) ?
        [...(existing as unknown[]), ...(value as unknown[])]
      : value;
  }

  return merged;
};

/**
 * `overlay` laid over `base` the way Claude Code merges two setting sources:
 * hook events and permission lists concatenate, any other key the overlay
 * sets wins.
 */
const mergeSettings = (base: Settings, overlay: Settings): Settings => ({
  ...base,
  ...overlay,
  hooks: concatenateLists(base.hooks, overlay.hooks),
  permissions: concatenateLists(base.permissions, overlay.permissions),
});

const LOCAL_SETTINGS = '.claude/settings.local.json';

/**
 * The provider keys of the developer's untracked `.claude/settings.local.json`
 * in the MAIN checkout, never the audited tree: a branch can force-add the
 * file, and a linked worktree has none. The local source is off for a child,
 * and a provider set only there (a key helper, a base URL) would leave the
 * child unable to reach the model. Its hooks and permissions stay out, and a
 * copy tracked in the main checkout is ignored, since a branch controls it.
 */
const localProviderSettings = (
  effects: Effects,
  mainRoot: string
): Settings => {
  const tracked = effects.run('git', [
    '-C',
    mainRoot,
    'ls-files',
    '--error-unmatch',
    LOCAL_SETTINGS,
  ]);

  if (tracked.exitCode === 0) return {};

  const local = parseSettings(
    effects.readFile(path.join(mainRoot, LOCAL_SETTINGS)),
    `your ${LOCAL_SETTINGS}`
  );

  return {
    ...(local.apiKeyHelper === undefined ?
      {}
    : {apiKeyHelper: local.apiKeyHelper}),
    ...(local.env === undefined ? {} : {env: local.env}),
  };
};

/** The merge base's project settings, its hooks run from the machinery copy. */
const baseProjectSettings = (
  effects: Effects,
  {machineryRoot, mainRoot}: {machineryRoot: string; mainRoot: string}
): Settings => {
  const committed = parseSettings(
    effects.readFile(path.join(machineryRoot, '.claude/settings.json')),
    "the merge base's .claude/settings.json"
  );
  const local = localProviderSettings(effects, mainRoot);
  const settings: Settings = {
    ...committed,
    ...local,
    ...(isObject(committed.env) && isObject(local.env) ?
      {env: {...committed.env, ...local.env}}
    : {}),
  };

  if (settings.hooks === undefined) return settings;

  return {
    ...settings,
    hooks: rewriteHookCommands(
      settings.hooks,
      path.join(machineryRoot, '.claude/hooks')
    ),
  };
};

/**
 * Every `CLAUDE.md` and `.claude/rules` file at the merge base, at any depth
 * (`apps/web/CLAUDE.md`), root `CLAUDE.md` first, each under a heading naming
 * its path. A path-scoped rule is included whole: a child cannot load it on
 * demand once project sources are off.
 */
const baseInstructions = (effects: Effects, machineryRoot: string): string => {
  const rootInstructions = path.join(machineryRoot, 'CLAUDE.md');
  // The `.gaia` folder holds the machinery itself, never a convention source.
  const listed = effects.run('find', [
    machineryRoot,
    '-path',
    path.join(machineryRoot, '.gaia'),
    '-prune',
    '-o',
    '-type',
    'f',
    '(',
    '-name',
    'CLAUDE.md',
    '-o',
    '-path',
    '*/.claude/rules/*.md',
    ')',
    '-print',
  ]);
  const others =
    listed.exitCode === 0 ?
      listed.stdout
        .split('\n')
        .filter((file) => file !== '' && file !== rootInstructions)
        .toSorted((first, second) => first.localeCompare(second))
    : [];

  return [rootInstructions, ...others]
    .map((file) => ({file, text: effects.readFile(file)}))
    .filter(
      (entry): entry is {file: string; text: string} => entry.text !== undefined
    )
    .map(
      ({file, text}) =>
        `# ${path.relative(machineryRoot, file)}\n\n${text.trim()}\n`
    )
    .join('\n');
};

export type ChildIsolation = {
  /** Absent when the merge base has no `CLAUDE.md` and no rules. */
  instructionsFile?: string;
  writeSettingsFile: string;
};

/** Deletes the settings files that carry the local provider env, once the audit ends. */
export const removeChildSettings = (
  effects: Effects,
  auditFolder: string
): void => {
  effects.run('rm', [
    '-f',
    path.join(auditFolder, 'write-settings.json'),
    path.join(auditFolder, 'read-only-settings.json'),
  ]);
};

// What the driver alone writes in the audit folder. A write child reads the
// folder and writes elsewhere in it (the test evaluator's verdicts).
const DRIVER_OWNED_FILES = [
  'brief.md',
  'calls/**',
  'distiller-input.md',
  'instructions.md',
  'read-only-settings.json',
  'write-settings.json',
];

/**
 * A deny rule binds even under `bypassPermissions`, and an `Edit` rule covers
 * every file-editing tool. A leading `//` is an absolute path. Bash writes are
 * outside it.
 */
const denyDriverFileEdits = (auditFolder: string): Settings => ({
  permissions: {
    deny: DRIVER_OWNED_FILES.map(
      (file) => `Edit(/${path.join(auditFolder, file)})`
    ),
  },
});

/** Writes the write children's settings and the shared instructions file. */
export const writeChildIsolation = (
  effects: Effects,
  {
    auditFolder,
    machineryRoot,
    mainRoot,
  }: {auditFolder: string; machineryRoot: string; mainRoot: string}
): ChildIsolation => {
  const writeSettingsFile = path.join(auditFolder, 'write-settings.json');
  const instructions = baseInstructions(effects, machineryRoot);

  effects.writeFile(
    writeSettingsFile,
    `${JSON.stringify(
      mergeSettings(
        baseProjectSettings(effects, {machineryRoot, mainRoot}),
        denyDriverFileEdits(auditFolder)
      ),
      undefined,
      2
    )}\n`,
    OWNER_ONLY
  );

  if (instructions === '') return {writeSettingsFile};

  const instructionsFile = path.join(auditFolder, 'instructions.md');

  effects.writeFile(instructionsFile, instructions);

  return {instructionsFile, writeSettingsFile};
};

const withoutPermissions = (settings: Settings): Settings => {
  const rest: Settings = {...settings};

  delete rest.permissions;

  return rest;
};

/**
 * Writes the read-only child settings from `print_child_settings`, the single
 * owner of the read-only allow rows and the guard hook. The merge base's own
 * permission rows are left out, so its allow list never widens them.
 */
export const writeReadOnlySettings = (
  effects: Effects,
  {
    auditFolder,
    machineryRoot,
    mainRoot,
    root,
  }: {
    auditFolder: string;
    machineryRoot: string;
    mainRoot: string;
    root: string;
  }
): string => {
  const library = path.join(
    machineryRoot,
    '.gaia/scripts/audit-code-review-child.sh'
  );
  const guard = path.join(
    machineryRoot,
    '.gaia/scripts/audit-code-review-guard.sh'
  );
  const attempt = path.join(auditFolder, 'read-only-attempt');
  const settingsFile = path.join(auditFolder, 'read-only-settings.json');

  effects.mkdir(attempt);

  const printed = effects.run('bash', [
    '-c',
    '. "$1" && print_child_settings "$2" "$3" "$4"',
    'print-child-settings',
    library,
    root,
    attempt,
    guard,
  ]);

  if (printed.exitCode !== 0 || printed.stdout.trim() === '') {
    throw new Error(
      `could not print the read-only child settings: ${printed.stderr.trim()}`
    );
  }

  effects.writeFile(
    settingsFile,
    `${JSON.stringify(
      mergeSettings(
        withoutPermissions(
          baseProjectSettings(effects, {machineryRoot, mainRoot})
        ),
        JSON.parse(printed.stdout) as Record<string, unknown>
      ),
      undefined,
      2
    )}\n`,
    OWNER_ONLY
  );

  return settingsFile;
};
