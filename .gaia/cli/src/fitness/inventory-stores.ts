import {lstatSync, readdirSync} from 'node:fs';
import type {Dirent} from 'node:fs';
import path from 'node:path';

export const STORE_NAMES = [
  'memory',
  'user_agent_memory',
  'project_agent_memory',
  'rules',
  'wiki',
  'claude_md',
] as const;

export type StoreName = (typeof STORE_NAMES)[number];

/** `CLAUDE.md` is looked for at most this many path segments below the root. */
const CLAUDE_MD_MAX_DEPTH = 3;

const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
]);

const WORKTREES_DIRECTORY = '.claude/worktrees';

/** How Claude Code keys a project's memory directory: every other character becomes a dash. */
export const memoryKey = (root: string): string =>
  root.replaceAll(/[^\dA-Z-]/gi, '-');

const isDirectoryNotLink = (directory: string): boolean => {
  try {
    return lstatSync(directory).isDirectory();
  } catch {
    return false;
  }
};

type WalkOptions = {
  matches: (entry: Dirent) => boolean;
  maximumDepth: number;
  skipDirectory: (relative: string, entry: Dirent) => boolean;
};

type WalkPosition = {depth: number; prefix: string};

const WALK_START: WalkPosition = {depth: 1, prefix: ''};

/** Regular files below `directory` that match, never following a symbolic link. */
const walk = (
  directory: string,
  options: WalkOptions,
  position: WalkPosition
): string[] => {
  const {depth, prefix} = position;
  let entries: Dirent[];

  try {
    entries = readdirSync(directory, {withFileTypes: true});
  } catch {
    return [];
  }

  return entries.flatMap((entry) => {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;

    if (entry.isFile()) return options.matches(entry) ? [relative] : [];

    if (
      entry.isDirectory() &&
      depth < options.maximumDepth &&
      !options.skipDirectory(relative, entry)
    ) {
      return walk(path.join(directory, entry.name), options, {
        depth: depth + 1,
        prefix: relative,
      });
    }

    return [];
  });
};

const isMarkdown = (entry: Dirent): boolean => entry.name.endsWith('.md');

const markdownBelow = (directory: string): string[] =>
  isDirectoryNotLink(directory) ?
    walk(
      directory,
      {
        matches: isMarkdown,
        maximumDepth: Number.MAX_SAFE_INTEGER,
        skipDirectory: () => false,
      },
      WALK_START
    )
  : [];

const claudeMdBelow = (root: string): string[] =>
  walk(
    root,
    {
      matches: (entry) => entry.name === 'CLAUDE.md',
      maximumDepth: CLAUDE_MD_MAX_DEPTH,
      skipDirectory: (relative, entry) =>
        SKIPPED_DIRECTORIES.has(entry.name) || relative === WORKTREES_DIRECTORY,
    },
    WALK_START
  );

export type StoreLocation = {
  /** The directory the store is read from. */
  directory: string;
  /** Prefix written before each store-relative path in the output. */
  label: string;
  relatives: readonly string[];
};

export const locateStores = (
  root: string,
  home: string
): Readonly<Record<StoreName, StoreLocation>> => {
  const memoryDirectory = path.join(
    home,
    '.claude',
    'projects',
    memoryKey(root),
    'memory'
  );
  const userAgentDirectory = path.join(home, '.claude', 'agent-memory');
  const projectAgentDirectory = path.join(root, '.claude', 'agent-memory');
  const rulesDirectory = path.join(root, '.claude', 'rules');
  const wikiDirectory = path.join(root, 'wiki');

  return {
    claude_md: {
      directory: root,
      label: '',
      relatives: claudeMdBelow(root),
    },
    memory: {
      directory: memoryDirectory,
      label: '<memory>/',
      relatives: markdownBelow(memoryDirectory),
    },
    project_agent_memory: {
      directory: projectAgentDirectory,
      label: '.claude/agent-memory/',
      relatives: markdownBelow(projectAgentDirectory),
    },
    rules: {
      directory: rulesDirectory,
      label: '.claude/rules/',
      relatives: markdownBelow(rulesDirectory),
    },
    user_agent_memory: {
      directory: userAgentDirectory,
      label: '<agent-memory>/',
      relatives: markdownBelow(userAgentDirectory),
    },
    wiki: {
      directory: wikiDirectory,
      label: 'wiki/',
      relatives: markdownBelow(wikiDirectory),
    },
  };
};
