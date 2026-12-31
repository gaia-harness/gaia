/**
 * `gaia audit exempt --root <abs worktree> --base <commit> --head <commit>`:
 * whether every change from `base`, the merge base, to `head` is to comments,
 * docs or plain class names, so the pull request may merge with no audit and
 * no review. The merge gate runs it itself, so it takes every path list from
 * `base`, and the checkout's own copies can only add to them: a branch cannot
 * exempt itself. It makes no model or GitHub call and leaves nothing behind.
 *
 * A wrong yes merges unread code. So a file is exempt only when it is proven to
 * be, and one unproven file leaves the whole pull request on its usual route.
 * Shell, YAML, CSS and JSON have no such proof, comments included; the one JSON
 * file with a proof of its own is the wiki's state file.
 *
 * Prints `exempt <head>` and exits 0; prints `not exempt: <why>`, for the first
 * unproven file, and exits 1; or exits 2 when it cannot answer.
 */
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {structuredError} from '../stderr.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {loadTypescript} from '../util/load-typescript.js';
import {
  DATA_FOLDER,
  isCommentOrClassOnly,
  SCRIPT_FILE,
} from './comment-only.js';
import type {Effects} from './effects.js';
import {importedTest, linkedTest} from './exempt-loaded-pages.js';
import {isWikiStateBump} from './exempt-wiki-state.js';
import {materializeMachinery} from './machinery.js';
import {globMatcher, readPathClasses} from './path-classes.js';
import {isDirectiveChanged, TEST_DATA_FOLDER} from './prose-only.js';
import type {SignalPathContext} from './signal.js';
import {git, headCommit, mktempDirectory, showAt} from './step-helpers.js';
import {
  fullAuditNeeds,
  instructionProseFor,
  unprovableModePaths,
} from './tier-paths.js';
import {STATE_FILE as WIKI_STATE_FILE} from './tier-wiki.js';

export const EXEMPT_EXIT = {exempt: 0, refused: 2, unproven: 1} as const;

type Options = {base: string; head: string; root: string};

type Tree = Options & {effects: Effects};

const isMarkdown = (file: string): boolean => file.endsWith('.md');

/** The paths of a listing; a git that cannot list them leaves no answer. */
const listed = (
  tree: Tree,
  verb: string,
  args: readonly string[]
): string[] => {
  const result = git(tree, ...gitZArgs(verb, args));

  if (result.exitCode !== 0) {
    throw new Error(`git ${verb} failed: ${result.stderr.trim()}`);
  }

  return splitZStream(result.stdout);
};

// A submodule a setting hides from the diff is a change nobody would be told of.
const changedFiles = (tree: Tree): string[] =>
  listed(tree, 'diff-tree', [
    '-r',
    '--name-only',
    '--no-renames',
    '--ignore-submodules=none',
    tree.base,
    tree.head,
  ]);

const REPLACEMENT_CHARACTER = '\u{FFFD}';

/** Why a changed script is not proven, or undefined when it is. */
const whyScriptIsCode = (
  tree: Tree,
  files: readonly string[]
): string | undefined => {
  if (files.length === 0) return undefined;

  // This command's own compiler, never one the pull request names.
  const ts = loadTypescript(path.dirname(fileURLToPath(import.meta.url)));

  if (ts === undefined)
    throw new Error('no TypeScript to compare scripts with');

  const code = files.find((file) => {
    const before = showAt(tree, tree.base, file);
    const after = showAt(tree, tree.head, file);

    return (
      before === undefined ||
      after === undefined ||
      // Two different invalid bytes both decode to it, so they compare equal.
      before.includes(REPLACEMENT_CHARACTER) ||
      after.includes(REPLACEMENT_CHARACTER) ||
      !isCommentOrClassOnly(ts, {after, before, file})
    );
  });

  return code === undefined ? undefined : (
      `${code} changes more than comments and plain class names`
    );
};

const PACKAGE_FOLDER = /^(?:apps|packages)\/[^/]+(?=\/)/;
const PACKAGE_FILE = /^(.+)\/(?:gaia\.)?package\.json$/;

/**
 * The path of a file inside the innermost app or package that holds it, or
 * undefined for a file outside them all.
 */
const pathInPackageFor = (
  tree: Tree
): ((file: string) => string | undefined) => {
  const folders = new Set(
    listed(tree, 'ls-tree', ['-r', '--name-only', tree.base]).flatMap(
      (file) => PACKAGE_FILE.exec(file)?.[1] ?? []
    )
  );

  return (file) => {
    const conventional = PACKAGE_FOLDER.exec(file)?.[0];
    const [innermost] = [
      ...folders,
      ...(conventional === undefined ? [] : [conventional]),
    ]
      .filter((folder) => file.startsWith(`${folder}/`))
      .toSorted((a, b) => b.length - a.length);

    return innermost === undefined ? undefined : (
        file.slice(innermost.length + 1)
      );
  };
};

// An app may load any other Markdown it holds as content.
const isPackageDocument = (relative: string): boolean =>
  relative.startsWith('docs/') ||
  path.posix.basename(relative).toLowerCase() === 'readme.md';

// Files a coding agent loads by name, wherever they are.
const AGENT_FILE = /(?:^|\/)(?:agents|claude|gemini|skill)(?:\.\w+)?\.md$/i;
// Tools read the Markdown of their own dot-folder as configuration.
const DOT_FOLDER = /(?:^|\/)\.[^/]+\//;

/** Why a changed Markdown file is not docs by its path alone, before any list is read. */
const whyPathIsCode = (
  tree: Tree,
  files: readonly string[]
): string | undefined => {
  const pathInPackage = pathInPackageFor(tree);

  for (const file of files) {
    if (AGENT_FILE.test(file) || DOT_FOLDER.test(file)) {
      return `${file} is read by an agent or a tool`;
    }

    if (DATA_FOLDER.test(file) || TEST_DATA_FOLDER.test(file)) {
      return `${file} is in a test folder`;
    }

    const relative = pathInPackage(file);

    if (relative !== undefined && !isPackageDocument(relative)) {
      return `${file} may be content its app loads`;
    }
  }

  return undefined;
};

/** Why the merge base's lists, imports or symlinks make a changed Markdown file more than docs. */
const whyListedIsCode = (
  context: SignalPathContext,
  files: readonly string[]
): string | undefined => {
  const read = readPathClasses(context.effects, context.machineryRoot);

  if (!read.ok) throw new Error(read.message);

  const {audited, executedWiki, instruction} = read.classes;

  // Without the lists no page can be told to be off them.
  if (audited === undefined || executedWiki === undefined) {
    throw new Error('the merge base has no list of audited or executed pages');
  }

  const isAudited = globMatcher([...audited, ...executedWiki]);
  const isInstruction = instructionProseFor(context, read);
  const isImported = importedTest(context, instruction);
  const isLinked = linkedTest(context);
  const listedFile = files.find(
    (file) => isAudited(file) || isInstruction(file)
  );

  if (listedFile !== undefined) {
    return `${listedFile} is an instruction, an executed page or an audited file`;
  }

  const loaded = files.find((file) => isImported(file) || isLinked(file));

  return loaded === undefined ?
      fullAuditNeeds(context, files)[0]?.reason
    : `${loaded} is a page that another file imports or a symlink points to`;
};

/** Runs `check` with a temp folder that goes away with it. */
const withTemporaryFolder = <Result>(
  effects: Effects,
  check: (folder: string) => Result
): Result => {
  // With no listener, SIGINT or SIGTERM exits Node without running the
  // `finally` blocks, which would leave the folder behind.
  const releaseSignals = effects.onSignal(() => {});

  try {
    const folder = mktempDirectory(
      effects,
      path.join(tmpdir(), 'gaia-audit-exempt.XXXXXXXX')
    );

    if (folder === undefined) throw new Error('could not make a temp folder');

    try {
      return check(folder);
    } finally {
      if (effects.run('rm', ['-rf', folder]).exitCode !== 0) {
        process.stderr.write(
          `gaia audit: could not remove temp folder ${folder}\n`
        );
      }
    }
  } finally {
    releaseSignals();
  }
};

/** Why the change is not exempt, or undefined when all of it is proven. */
const whyNotExempt = (tree: Tree): string | undefined => {
  const {base, effects, head, root} = tree;

  // The protected and instruction paths are read at HEAD as well as at `base`.
  if (headCommit(tree) !== head) {
    throw new Error(`${head} is not the commit checked out in ${root}`);
  }

  if (git(tree, 'merge-base', '--is-ancestor', base, head).exitCode !== 0) {
    throw new Error(`${base} is not an ancestor of ${head}`);
  }

  const files = changedFiles(tree);

  if (files.length === 0) return 'nothing changed';

  const unread = files.find(
    (file) =>
      !isMarkdown(file) && !SCRIPT_FILE.test(file) && file !== WIKI_STATE_FILE
  );

  if (unread !== undefined) {
    return `${unread} is neither Markdown nor a script`;
  }

  const unprovable = unprovableModePaths(tree, `${base}..${head}`);

  if (unprovable === undefined) throw new Error('cannot read the file modes');

  const relinked = files.find((file) => unprovable.has(file));

  if (relinked !== undefined) {
    return `${relinked} changes its file mode, or is a link or submodule`;
  }

  if (
    files.includes(WIKI_STATE_FILE) &&
    !isWikiStateBump(
      showAt(tree, base, WIKI_STATE_FILE),
      showAt(tree, head, WIKI_STATE_FILE)
    )
  ) {
    return `${WIKI_STATE_FILE} is added or deleted, does not parse, or changes more than the last commits and dates it records`;
  }

  const code = whyScriptIsCode(
    tree,
    files.filter((file) => SCRIPT_FILE.test(file))
  );

  if (code !== undefined) return code;

  const pages = files.filter((file) => isMarkdown(file));

  if (pages.length === 0) return undefined;

  const misplaced = whyPathIsCode(tree, pages);

  if (misplaced !== undefined) return misplaced;

  // A tool reads a page's directive comments, such as the release scrub's.
  const directed = pages.find((file) =>
    isDirectiveChanged(showAt(tree, base, file), showAt(tree, head, file))
  );

  if (directed !== undefined) {
    return `${directed} changes a directive comment or moves text across one`;
  }

  return withTemporaryFolder(effects, (folder) => {
    const machinery = materializeMachinery(effects, {
      auditFolder: folder,
      base,
      root,
    });

    if (!machinery.ok) throw new Error(machinery.message);

    return whyListedIsCode(
      {
        auditFolder: folder,
        base,
        effects,
        machineryRoot: machinery.machineryRoot,
        root,
      },
      pages
    );
  });
};

/** Prints the answer and returns its exit code. */
export const runExempt = (
  effects: Effects,
  options: Options,
  write: (text: string) => void = (text) => {
    process.stdout.write(text);
  }
): number => {
  try {
    const why = whyNotExempt({...options, effects});

    write(
      why === undefined ? `exempt ${options.head}\n` : `not exempt: ${why}\n`
    );

    return why === undefined ? EXEMPT_EXIT.exempt : EXEMPT_EXIT.unproven;
  } catch (error: unknown) {
    structuredError({
      code: 'exempt_failed',
      message: error instanceof Error ? error.message : String(error),
    });

    return EXEMPT_EXIT.refused;
  }
};
