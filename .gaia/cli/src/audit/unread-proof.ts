/**
 * The proof that a change needs no review: every file is a script that differs
 * only in comments (or class names, unless `isClassNameCode`), docs no agent or
 * tool reads, or a bump of the wiki's state file. A wrong yes merges unread code, so a file with no proof is code: shell,
 * YAML, CSS and JSON have none, comments included, the wiki's state file aside.
 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {loadTypescript} from '../util/load-typescript.js';
import {
  DATA_FOLDER,
  isCommentOnly,
  isCommentOrClassOnly,
  SCRIPT_FILE,
} from './comment-only.js';
import type {Effects} from './effects.js';
import {importedTest, linkedTest} from './exempt-loaded-pages.js';
import {isWikiStateBump} from './exempt-wiki-state.js';
import {globMatcher, readPathClasses} from './path-classes.js';
import {isDirectiveChanged, TEST_DATA_FOLDER} from './prose-only.js';
import type {SignalPathContext} from './signal.js';
import {git, showAt} from './step-helpers.js';
import {
  fullAuditNeeds,
  instructionProseFor,
  unprovableModePaths,
} from './tier-paths.js';
import {STATE_FILE as WIKI_STATE_FILE} from './tier-wiki.js';

type Tree = {
  /** The commit or tree the files are compared with. */
  before: string;
  effects: Effects;
  /** The commit checked out in `root`. */
  head: string;
  root: string;
};

const isMarkdown = (file: string): boolean => file.endsWith('.md');

/** The paths of a listing; a git that cannot list them leaves no answer. */
export const listed = (
  tree: Pick<Tree, 'effects' | 'root'>,
  verb: string,
  args: readonly string[]
): string[] => {
  const result = git(tree, ...gitZArgs(verb, args));

  if (result.exitCode !== 0) {
    throw new Error(`git ${verb} failed: ${result.stderr.trim()}`);
  }

  return splitZStream(result.stdout);
};

const REPLACEMENT_CHARACTER = '\u{FFFD}';

/** Why a changed script is not proven, or undefined when it is. */
const whyScriptIsCode = (
  tree: Tree,
  files: readonly string[],
  isClassNameCode: boolean
): string | undefined => {
  if (files.length === 0) return undefined;

  // This command's own compiler, never one the pull request names.
  const ts = loadTypescript(path.dirname(fileURLToPath(import.meta.url)));

  if (ts === undefined)
    throw new Error('no TypeScript to compare scripts with');

  const isUncoded = isClassNameCode ? isCommentOnly : isCommentOrClassOnly;
  const code = files.find((file) => {
    const before = showAt(tree, tree.before, file);
    const after = showAt(tree, tree.head, file);

    return (
      before === undefined ||
      after === undefined ||
      // Two different invalid bytes both decode to it, so they compare equal.
      before.includes(REPLACEMENT_CHARACTER) ||
      after.includes(REPLACEMENT_CHARACTER) ||
      !isUncoded(ts, {after, before, file})
    );
  });

  return code === undefined ? undefined : (
      `${code} changes more than comments${isClassNameCode ? '' : ' and plain class names'}`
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
    listed(tree, 'ls-tree', ['-r', '--name-only', tree.before]).flatMap(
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

/**
 * Why `files`, changed from `before` to `head`, are not proven to need no
 * review, or undefined when all of them are. Throws when it cannot tell.
 * `withLists` gives the check the merge base's lists, and is called only when
 * a page needs them.
 */
export const whyUnread = (
  tree: Tree,
  files: readonly string[],
  {
    isClassNameCode,
    withLists,
  }: {
    isClassNameCode: boolean;
    withLists: (
      check: (context: SignalPathContext) => string | undefined
    ) => string | undefined;
  }
): string | undefined => {
  const {before, head} = tree;

  const unread = files.find(
    (file) =>
      !isMarkdown(file) && !SCRIPT_FILE.test(file) && file !== WIKI_STATE_FILE
  );

  if (unread !== undefined) {
    return `${unread} is neither Markdown nor a script`;
  }

  const unprovable = unprovableModePaths(tree, `${before}..${head}`);

  if (unprovable === undefined) throw new Error('cannot read the file modes');

  const relinked = files.find((file) => unprovable.has(file));

  if (relinked !== undefined) {
    return `${relinked} changes its file mode, or is a link or submodule`;
  }

  if (
    files.includes(WIKI_STATE_FILE) &&
    !isWikiStateBump(
      showAt(tree, before, WIKI_STATE_FILE),
      showAt(tree, head, WIKI_STATE_FILE)
    )
  ) {
    return `${WIKI_STATE_FILE} is added or deleted, does not parse, or changes more than the last commits and dates it records`;
  }

  const code = whyScriptIsCode(
    tree,
    files.filter((file) => SCRIPT_FILE.test(file)),
    isClassNameCode
  );

  if (code !== undefined) return code;

  const pages = files.filter((file) => isMarkdown(file));

  if (pages.length === 0) return undefined;

  const misplaced = whyPathIsCode(tree, pages);

  if (misplaced !== undefined) return misplaced;

  // A tool reads a page's directive comments, such as the release scrub's.
  const directed = pages.find((file) =>
    isDirectiveChanged(showAt(tree, before, file), showAt(tree, head, file))
  );

  if (directed !== undefined) {
    return `${directed} changes a directive comment or moves text across one`;
  }

  return withLists((context) => whyListedIsCode(context, pages));
};
