/**
 * What the tier plan asks of a set of changed paths: which changed since a
 * head, which need the full audit, which are instruction prose, and which the
 * prose proof cannot judge. Every answer that cannot be read is the one that
 * leads to the wider audit.
 */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {CLI_BUNDLES, isBundleRebuilt} from './bundle-check.js';
import {protectedPathStatuses} from './fix-commit.js';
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
const headEnforcementPaths = (
  context: Pick<FlowContext, 'effects' | 'root'>
): string[] | undefined => {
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

/** One reason a set of changed paths needs the full audit. */
type FullAuditNeed = {
  /** The file, when it is protected and nothing more: not an enforcement path. */
  protectedFile?: string;
  reason: string;
};

/**
 * What in `files` needs the full audit: each path the merge base or HEAD lists
 * as protected or enforcement, and any path whose protection could not be
 * read.
 */
export const fullAuditNeeds = (
  context: Pick<
    FlowContext,
    'auditFolder' | 'effects' | 'machineryRoot' | 'root'
  >,
  files: readonly string[]
): FullAuditNeed[] => {
  // With no path there is nothing a list could name.
  if (files.length === 0) return [];

  const enforcement = tryReadEnforcementPaths(context);

  const atHead = headEnforcementPaths(context);

  if (enforcement === undefined || atHead === undefined) {
    return [{reason: 'the enforcement paths could not be read'}];
  }

  const enforced = new Set([...enforcement, ...atHead]);
  const statuses = protectedPathStatuses(
    context,
    files.filter((file) => !enforced.has(file)),
    {alsoRoot: context.root}
  );

  return files.flatMap((file) => {
    if (enforced.has(file)) {
      return [{reason: `${file} is an enforcement path`}];
    }

    const status = statuses.get(file);

    if (status === 'protected') {
      return [{protectedFile: file, reason: `${file} is protected`}];
    }

    return status === 'not-protected' ?
        []
      : [{reason: `whether ${file} is protected could not be read`}];
  });
};

/**
 * The instruction files' lines that mention `wiki/`, at the merge base and at
 * HEAD. Matching a known page path against them, rather than parsing paths
 * out, keeps page names with spaces or parentheses. Reading both trees only
 * widens the class. Undefined when git cannot read them.
 */
const instructionWikiMentions = (
  context: Pick<FlowContext, 'base' | 'effects' | 'root'>,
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
  context: Pick<FlowContext, 'base' | 'effects' | 'root'>,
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
  context: Pick<FlowContext, 'effects' | 'root'>,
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

// Rules, skills and commands, and the CLAUDE.md files outside `.claude` and
// `.gaia`. An agent definition, a hook's Markdown, an audit prompt and the
// threat model page decide a verdict, so none of them is here.
const INSTRUCTION_PROSE =
  /^(?:.+\/)?\.claude\/(?:commands|rules|skills)\/.+\.md$|^(?!(?:.+\/)?\.(?:claude|gaia)\/)(?:.+\/)?CLAUDE\.md$/;

/** A kind of protected file whose change may be reviewed without the whole branch. */
type NarrowableKind = {
  /** Proves the change needs no review of its own; absent when it gets one. */
  check?: {failure: string; isPassing: (context: FlowContext) => boolean};
  isKind: (file: string) => boolean;
};

const bundleKind: NarrowableKind = {
  check: {
    failure: 'its rebuild check did not pass',
    isPassing: isBundleRebuilt,
  },
  isKind: (file) => CLI_BUNDLES.includes(file),
};

const narrowableKinds: readonly NarrowableKind[] = [
  bundleKind,
  {isKind: (file) => INSTRUCTION_PROSE.test(file)},
];

// Why a change over `range` cannot be reviewed without the whole branch,
// undefined when it can: every need must be a protected file of one of `kinds`,
// still a plain file with its mode, that passes its kind's check. The checks
// run last, so a rebuild is paid for only when nothing else forces the wider
// review.
const whyNotNarrowable = (
  context: FlowContext,
  {
    kinds,
    needs,
    range,
  }: {
    kinds: readonly NarrowableKind[];
    needs: readonly FullAuditNeed[];
    range: string;
  }
): string | undefined => {
  const blocking = needs.find(
    ({protectedFile}) =>
      protectedFile === undefined ||
      !kinds.some(({isKind}) => isKind(protectedFile))
  );

  if (blocking !== undefined) return blocking.reason;

  const unprovable = unprovableModePaths(context, range);

  if (unprovable === undefined) return 'the file modes could not be read';

  const relinked = needs.find(({protectedFile = ''}) =>
    unprovable.has(protectedFile)
  );

  if (relinked !== undefined) {
    return `${relinked.reason}, and changes its file mode, or is a link or submodule`;
  }

  for (const {check, isKind} of kinds) {
    const need = needs.find(({protectedFile = ''}) => isKind(protectedFile));

    if (need !== undefined && check?.isPassing(context) === false) {
      return `${need.reason}, and ${check.failure}`;
    }
  }

  return undefined;
};

/**
 * Why a rerun needs the full audit for `needs`, undefined when it does not: a
 * run must have reviewed the whole branch, and every need must be narrowable
 * (`whyNotNarrowable`) by one of `narrowableKinds`.
 */
export const whyRerunNeedsFullAudit = (
  context: FlowContext,
  {
    ancestor,
    hasFullReview,
    needs,
  }: {
    ancestor: string;
    hasFullReview: () => boolean;
    needs: readonly FullAuditNeed[];
  }
): string | undefined => {
  const [first] = needs;

  if (first === undefined) return undefined;
  if (!hasFullReview()) return first.reason;

  return whyNotNarrowable(context, {
    kinds: narrowableKinds,
    needs,
    range: `${ancestor}..HEAD`,
  });
};

/**
 * Why the review of the changes over `range`, which ends at HEAD, must read the
 * whole branch for `needs`, undefined when each is a CLI bundle proven to be a
 * rebuild of its source. Protected prose is not let past here, as it is for a
 * rerun.
 */
export const whyChangesNeedFullReview = (
  context: FlowContext,
  {needs, range}: {needs: readonly FullAuditNeed[]; range: string}
): string | undefined =>
  whyNotNarrowable(context, {kinds: [bundleKind], needs, range});
