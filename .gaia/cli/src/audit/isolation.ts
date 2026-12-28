/**
 * What each audit child loads in place of the audited tree's own project
 * sources. A child starts with `--setting-sources user`, so the branch's
 * `CLAUDE.md`, `.claude/rules`, settings and hooks never reach it; it gets
 * the merge base's copies from the machinery folder instead. The child still
 * reads the audited tree's files: isolation decides which instructions and
 * hooks load, not what a child may read.
 */
import path from 'node:path';
import {denyDriverFiles, denyPrivateReads} from './child-permissions.js';
import type {Effects} from './effects.js';
import {baseInstructions} from './instructions.js';
import {changedPaths} from './path-classes.js';

/**
 * The prefix every hook registration in `.claude/settings.json` starts with
 * (`check-hook-command-rooting.sh` enforces the form). It resolves to the
 * child's working tree, the audited branch; the rewrite points it at the
 * merge base's copy of the hooks.
 */
const HOOK_COMMAND_PREFIX =
  '"$(git rev-parse --show-toplevel 2>/dev/null || printf %s "${CLAUDE_PROJECT_DIR:-.}")/.claude/hooks/';

/** The settings files can carry the developer's provider env, so only the owner reads them. */
const OWNER_ONLY = 0o600;

type Settings = Record<string, unknown>;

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
    .replaceAll(HOOK_COMMAND_PREFIX, `"${hooksFolder}/`)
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

export type ChildIsolation = {
  /** Absent when there is nothing to put in it. */
  instructionsFile?: string;
  /** The same without any app's own, for the calls that write and judge no app code. */
  rootInstructionsFile?: string;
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

/**
 * Writes the two instructions files for `changedFiles`. Each keeps its path, so
 * writing them again reaches every later call.
 */
export const writeInstructions = (
  effects: Effects,
  {
    auditFolder,
    changedFiles,
    machineryRoot,
  }: {
    auditFolder: string;
    /** `undefined` when git cannot list them: every rule is then included. */
    changedFiles: readonly string[] | undefined;
    machineryRoot: string;
  }
): Pick<ChildIsolation, 'instructionsFile' | 'rootInstructionsFile'> => {
  const instructions = baseInstructions(effects, {changedFiles, machineryRoot});

  const written = (name: string, text: string): string | undefined => {
    if (text === '') return undefined;

    const file = path.join(auditFolder, name);

    effects.writeFile(file, text);

    return file;
  };

  return {
    instructionsFile: written('instructions.md', instructions.all),
    rootInstructionsFile: written('instructions-root.md', instructions.root),
  };
};

/** Writes the write children's settings and the two instructions files. */
export const writeChildIsolation = (
  effects: Effects,
  {
    auditFolder,
    changedFiles,
    machineryRoot,
    mainRoot,
  }: {
    auditFolder: string;
    /** `undefined` when git cannot list them: every rule is then included. */
    changedFiles: readonly string[] | undefined;
    machineryRoot: string;
    mainRoot: string;
  }
): ChildIsolation => {
  const writeSettingsFile = path.join(auditFolder, 'write-settings.json');
  effects.writeFile(
    writeSettingsFile,
    `${JSON.stringify(
      mergeSettings(
        baseProjectSettings(effects, {machineryRoot, mainRoot}),
        denyDriverFiles(auditFolder)
      ),
      undefined,
      2
    )}\n`,
    OWNER_ONLY
  );

  return {
    ...writeInstructions(effects, {auditFolder, changedFiles, machineryRoot}),
    writeSettingsFile,
  };
};

const withoutPermissions = (settings: Settings): Settings => {
  const rest: Settings = {...settings};

  delete rest.permissions;

  return rest;
};

/**
 * The log a read-only call's guard hook writes each refused command to, under
 * `calls/`, which every child is denied (`child-permissions.ts`).
 * `print_child_settings` names the file in the folder it is handed.
 */
export const guardDenialsFile = (auditFolder: string): string =>
  path.join(auditFolder, 'calls', 'guard-denials.jsonl');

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
  const attempt = path.dirname(guardDenialsFile(auditFolder));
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
        mergeSettings(
          withoutPermissions(
            baseProjectSettings(effects, {machineryRoot, mainRoot})
          ),
          JSON.parse(printed.stdout) as Record<string, unknown>
        ),
        denyPrivateReads(auditFolder)
      ),
      undefined,
      2
    )}\n`,
    OWNER_ONLY
  );

  return settingsFile;
};

/** Every file the audit's calls start from, for the paths `range` changed. */
export const writeChildFiles = (
  effects: Effects,
  {
    range,
    root,
    ...folders
  }: {
    auditFolder: string;
    machineryRoot: string;
    mainRoot: string;
    range: string;
    root: string;
  }
): ChildIsolation & {readOnlySettingsFile: string} => ({
  ...writeChildIsolation(effects, {
    ...folders,
    changedFiles: changedPaths({effects, root}, range),
  }),
  readOnlySettingsFile: writeReadOnlySettings(effects, {...folders, root}),
});
