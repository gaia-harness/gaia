/**
 * What the tier plan asks of a set of changed paths: which changed since a
 * head, which need the full audit, which are instruction prose, and which the
 * prose proof cannot judge. Every answer that cannot be read is the one that
 * leads to the wider audit.
 */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {protectedPathStatus} from './fix-commit.js';
import {ENFORCEMENT_LIST_PATH, tryReadEnforcementPaths} from './fix-routing.js';
import {changedPaths, globMatcher} from './path-classes.js';
import type {PathClassesResult} from './path-classes.js';
import type {FlowContext} from './state.js';
import {git, showAt} from './step-helpers.js';

/**
 * Paths changed since `head` that the branch's own diff holds, now or at
 * `head`: a file put back to its base version leaves the diff, and the change
 * still has to be read. A catch-up merge's paths the branch never touched are
 * left out. Undefined when git cannot list them.
 */
export const branchChangesSince = (
  context: FlowContext,
  head: string
): string[] | undefined => {
  const sinceHead = changedPaths(context, `${head}..HEAD`);
  const onBranch = changedPaths(context, `${context.base}...HEAD`);
  const onBranchThen = changedPaths(context, `${context.base}...${head}`);

  if (
    sinceHead === undefined ||
    onBranch === undefined ||
    onBranchThen === undefined
  ) {
    return undefined;
  }

  const branchPaths = new Set([...onBranch, ...onBranchThen]);

  return sinceHead.filter((file) => branchPaths.has(file));
};

// One single-quoted entry, with or without a trailing comment.
const ENFORCEMENT_ENTRY = /^'([^']*)'(?:\s+#.*)?$/;

// The list's name anywhere but in an expansion: an append, a reassignment or a
// builtin that fills it, none of which the block read sees.
const ENFORCEMENT_WRITE = /(?<![\w#${])ENFORCEMENT_PATHS\b/;

// The entries of HEAD's own list, read as text so none of the branch's code
// runs. Undefined when the block is missing or holds a line this cannot read,
// or another line writes the list: the branch may have changed the list before
// the reviewed head, so a dropped entry would narrow the audit of a path it
// lists.
const headEnforcementPaths = (context: FlowContext): string[] | undefined => {
  const source = showAt(context, 'HEAD', ENFORCEMENT_LIST_PATH) ?? '';
  const lines = source.split('\n').map((line) => line.trim());
  const start = lines.indexOf('ENFORCEMENT_PATHS=(');
  const end = lines.indexOf(')', start + 1);

  if (start === -1 || end === -1) return undefined;

  const isWrittenElsewhere = lines.some(
    (line, index) =>
      (index < start || index > end) &&
      !line.startsWith('#') &&
      ENFORCEMENT_WRITE.test(line)
  );

  if (isWrittenElsewhere) return undefined;

  const entries = lines
    .slice(start + 1, end)
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => ENFORCEMENT_ENTRY.exec(line)?.[1]);

  return entries.every((entry) => entry !== undefined) ? entries : undefined;
};

/**
 * Why `files` need the full audit, none when they do not: each path the merge
 * base or HEAD lists as protected or enforcement, and any path whose
 * protection could not be read.
 */
export const fullAuditReasons = (
  context: FlowContext,
  files: readonly string[]
): string[] => {
  // With no path there is nothing a list could name.
  if (files.length === 0) return [];

  const enforcement = tryReadEnforcementPaths(context);

  const atHead = headEnforcementPaths(context);

  if (enforcement === undefined || atHead === undefined) {
    return ['the enforcement paths could not be read'];
  }

  const enforced = new Set([...enforcement, ...atHead]);

  return files.flatMap((file) => {
    if (enforced.has(file)) return [`${file} is an enforcement path`];

    const status = protectedPathStatus(context, file, {alsoRoot: context.root});

    if (status === 'protected') return [`${file} is protected`];

    return status === 'unknown' ?
        [`whether ${file} is protected could not be read`]
      : [];
  });
};

/**
 * The instruction files' lines that mention `wiki/`, at the merge base and at
 * HEAD. Matching a known page path against them, rather than parsing paths
 * out, keeps page names with spaces or parentheses. Reading both trees only
 * widens the class. Undefined when git cannot read them.
 */
const instructionWikiMentions = (
  context: FlowContext,
  instructionGlobs: readonly string[]
): string | undefined => {
  // Colour codes in the output would split a page path from its match.
  const result = git(
    context,
    '-c',
    'color.ui=never',
    'grep',
    '--no-color',
    '-h',
    '-F',
    '-e',
    'wiki/',
    context.base,
    'HEAD',
    '--',
    ...instructionGlobs.map((glob) => `:(glob)${glob}`)
  );

  // Exit 1 is "no match".
  return result.exitCode > 1 ? undefined : result.stdout;
};

// Why each entry is here, and the trailing `/`: beside the source.
// sanctioned copy of .claude/hooks/lib/audit-scope-wiki.sh#_AUDIT_SCOPE_WIKI_NEVER_INSTRUCTION
const WIKI_NEVER_INSTRUCTION = ['wiki/meta/', 'wiki/index.md'] as const;

const isNeverInstruction = (file: string): boolean =>
  WIKI_NEVER_INSTRUCTION.some((entry) =>
    entry.endsWith('/') ? file.startsWith(entry) : file === entry
  );

/**
 * Whether a file is instruction prose: an `instruction` glob, or a wiki page
 * whose whole path an instruction file names, the reports and the index in
 * `WIKI_NEVER_INSTRUCTION` aside. Unreadable classes or instruction files, or
 * classes naming no instruction glob (a file kept from before the class
 * existed), make every file instruction prose, so none is proven prose only.
 */
export const instructionProseFor = (
  context: FlowContext,
  classes: PathClassesResult
): ((file: string) => boolean) => {
  if (!classes.ok) return () => true;

  const {instruction} = classes.classes;

  if (instruction.length === 0) return () => true;

  const matches = globMatcher(instruction);
  const mentions = instructionWikiMentions(context, instruction);

  if (mentions === undefined) return () => true;

  return (file) =>
    matches(file) ||
    (file.startsWith('wiki/') &&
      file.endsWith('.md') &&
      !isNeverInstruction(file) &&
      mentions.includes(file));
};

// A symlink's blob is its target and a submodule's is a commit, so comparing
// their text proves nothing.
const LINK_MODES = new Set(['120000', '160000']);

/**
 * The paths whose text the prose proof cannot judge: a changed file mode (an
 * added or deleted file has no mode to change), or a symlink or submodule on
 * either side. Undefined when git cannot list them.
 */
export const unprovableModePaths = (
  context: FlowContext,
  range: string
): ReadonlySet<string> | undefined => {
  const diff = git(
    context,
    ...gitZArgs('diff', ['--raw', '--no-renames', range])
  );

  if (diff.exitCode !== 0) return undefined;

  // Each record is `:<old mode> <new mode> <old> <new> <status>`, then its path.
  const records = splitZStream(diff.stdout);
  const unprovable = new Set<string>();

  for (let index = 0; index + 1 < records.length; index += 2) {
    const [before = '', after = ''] = (records[index] ?? '')
      .slice(1)
      .split(' ');
    const isModeChange =
      before !== after && before !== '000000' && after !== '000000';

    if (isModeChange || LINK_MODES.has(before) || LINK_MODES.has(after)) {
      unprovable.add(records[index + 1] ?? '');
    }
  }

  return unprovable;
};
