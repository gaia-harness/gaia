/** A reviewer's cited file as a repository-relative path. */
import {realpathSync} from 'node:fs';
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {FlowContext} from './state.js';

// A listing that hangs counts as one git could not give.
const LISTING_TIMEOUT_SECONDS = 60;

// Whatever can stand before a path: quotes, brackets and Claude's `@` mention.
const BEFORE_PATH = /^[^\p{L}\p{N}._/$~]+/u;
// Location words written before the path (`see a.ts`, `line 12 of a.ts`).
// Lower case only, so a Title Case page name keeps its first word.
const LEADING_LOCATION =
  /^[([]?(?:(?:see|also|in|at|per|from|file|lines?\s+\d+(?:\s*[-–]\s*\d+)?(?:\s+(?:of|in))?)[,:]?\s+)+/u;
// A quoted path: the quotes bound it; location text after the path inside them
// is still cut, but location words before it are not.
const QUOTED_PATH = /^(?:([`"'])(.+?)\1|“(.+?)”|‘(.+?)’)/u;
// The shortest prefix ending in a file extension that no path character
// follows, so a space or bracket inside the name stays and location text after
// it goes. A `.` that ends the sentence is not a path character.
const EXTENSION_PATH =
  /^.*?\.[\p{L}\p{N}]+(?=$|[^\p{L}\p{M}\p{N}._/$~+-]|\.(?![\p{L}\p{N}]))/u;
// A file name can hold an extension-like dot and then a space
// (`Next.js Upgrade.md`), so the name goes on while what follows is more name
// ending in an extension. Between quotes any extension ends a name; unquoted,
// only a Markdown one (the pages whose names hold spaces). Either way no word
// may point to another file or a location, so that `README.md or CLAUDE.md`
// and `a.ts documented in README.md` stay their first file. The words are
// matched in lower case, so a Title Case page name keeps its `And`. For a name
// that matches no tracked file, the only kind compared by this cut: a
// non-Markdown name with a space after an extension-like dot is cut short when
// bare but kept whole when quoted, so its two spellings compare as different
// files and the security rule does not carry from one to the other.
const nameRestPattern = (extension: string): RegExp =>
  new RegExp(
    String.raw`^(?:\s+(?!(?:(?:and|also|are|as|at|but|by|for|from|has|in|is|lines?|near|nor|of|on|or|per|see|than|then|to|versus|via|vs|with)(?![\p{L}\p{N}])|[&+|=<>]|->))[^\s./:;,()[\]@#]+)+\.${extension}(?=$|[^\p{L}\p{M}\p{N}._/$~+-]|\.(?![\p{L}\p{N}]))`,
    'u'
  );
const QUOTED_NAME_REST = nameRestPattern(String.raw`\p{L}[\p{L}\p{N}]*`);
const BARE_NAME_REST = nameRestPattern('mdx?');
// An allowlist, since the punctuation that can follow a path has no end. `@`
// stays for scoped folders unless a line number follows it.
const PATH_TOKEN = /^(?:[\p{L}\p{M}\p{N}._/$~+-]|@(?!L?\d))*/u;

// A first name with no extension (`Dockerfile`, `scripts/deploy`) that is the
// whole value or that a note or line anchor (`:12`, `#L12`, `@L12`, `L12`)
// follows. A name shaped like a file (a folder path or a known extensionless
// kind) takes a note after any `:` or hyphen, or a space and a lower-case word.
// Any other word takes one after `:` or a hyphen only when no path follows, and
// never after a plain space: the first word of prose, or of a spaced file name,
// would read as a file.
const PLAIN_NAME = String.raw`[\p{L}\p{M}\p{N}_~$+-]`;
const NAME = String.raw`(?:${PLAIN_NAME}|@(?!L?\d))`;
const FOLDER_PATH = String.raw`(?:\.?${NAME}*\/)+${NAME}+`;
const FILE_SHAPED = String.raw`(?:${FOLDER_PATH}|\p{Lu}[\p{L}\p{N}_-]*file|LICENSE|CODEOWNERS|VERSION)`;
const NOTE = String.raw`$|[:#@]L?\d|\s+L\d|\s*[,;]|\s+(?:[—–]|lines?\s+\d|\((?![^()]*\)(?:\/|\.[\p{L}\p{N}_$([])))`;
const FILE_NOTE = String.raw`(?::|\s+-)\s|\s+\p{Ll}+(?![\p{L}\p{M}\p{N}._/$~+-])`;
const WORD_NOTE = String.raw`(?::|\s+-)\s+(?!${NAME}*[./])`;
const BARE_FIRST_NAME = new RegExp(
  `^(?:${FILE_SHAPED}(?=${NOTE}|${FILE_NOTE})|${PLAIN_NAME}+(?=${NOTE}|${WORD_NOTE}))`,
  'u'
);

// The cited value without its location words, quotes and leading punctuation.
const unwrap = (cited: string): {isQuoted: boolean; unwrapped: string} => {
  const trimmed = cited.trim().replace(LEADING_LOCATION, '');
  const match = QUOTED_PATH.exec(trimmed);
  const quoted = match?.[2] ?? match?.[3] ?? match?.[4];

  return {
    isQuoted: quoted !== undefined,
    unwrapped: (quoted?.trim() ?? trimmed).replace(BEFORE_PATH, ''),
  };
};

// `citedPath` without the bare-name cut, which reads a spaced name
// (`Stories as Tests.md`, a checkout under `OneDrive - Acme`) as a name and a
// note.
const extensionCut = (unwrapped: string, isQuoted: boolean): string => {
  let named = EXTENSION_PATH.exec(unwrapped)?.[0];

  if (named === undefined) return PATH_TOKEN.exec(unwrapped)?.[0] ?? '';

  const nameRest = isQuoted ? QUOTED_NAME_REST : BARE_NAME_REST;

  for (
    let rest = nameRest.exec(unwrapped.slice(named.length));
    rest !== null;
    rest = nameRest.exec(unwrapped.slice(named.length))
  ) {
    named += rest[0];
  }

  return named;
};

/**
 * The path in a reviewer's cited file, without its quotes or location text:
 * reviewers write `a.ts:12`, `"a.ts", line 12` or `@a.ts`. Location text has no
 * fixed form, so a quoted path drops what follows its closing quote, and any
 * path is cut after the first file extension that no path character follows and
 * no further part of the name follows; a
 * path with no extension keeps its leading token, and a first name with no
 * extension (`Dockerfile`, `scripts/deploy`) ends where a note or line anchor
 * follows it. The whole path is kept,
 * spaces and the `(` of a route group included: two files cut to one prefix
 * would count as one file. A leading `@` goes, so a scoped folder at the root
 * matches its unscoped name.
 */
export const citedPath = (cited: string): string => {
  const {isQuoted, unwrapped} = unwrap(cited);

  return (
    BARE_FIRST_NAME.exec(unwrapped)?.[0] ?? extensionCut(unwrapped, isQuoted)
  );
};

// A character that can sit inside a path. A tracked path starts a match only
// where none comes before it, so `ba.ts` never matches a tracked `a.ts`.
const PATH_CHARACTER = /[\p{L}\p{M}\p{N}._/$~+-]/u;
// What, after a match, means the cited path goes on: a path character other
// than `.`, or a `.` before a letter or digit (a `.` that ends the sentence
// does not).
const CONTINUES_PATH = /^(?:[\p{L}\p{M}\p{N}_/$~+-]|\.[\p{L}\p{N}])/u;

// Spellings of one path that git never lists: a doubled or `/./` separator and
// a leading `./`; also a diff's `a/` or `b/`, which a real top-level folder can
// share.
const REDUNDANT_SEPARATORS = /\/(?:\.?\/)+/gu;
const CURRENT_FOLDER = /^(?:\.\/)+/u;
const DIFF_PREFIX = /^[ab]\//u;

// Where a path starting at `start` may begin: past each prefix first. When a
// top-level `a/x` and `x` are both tracked, a diff's `a/x` must compare as `x`,
// or a security finding on `x` would not cover it; merging the two only
// withholds more.
const startsAt = (cited: string, start: number): number[] => {
  const rest = cited.slice(start);
  const current = CURRENT_FOLDER.exec(rest)?.[0].length ?? 0;
  const diff = DIFF_PREFIX.exec(rest.slice(current))?.[0].length ?? 0;

  const offsets = [start + current + diff, start + current, start];

  return [...new Set(offsets)];
};

/** A tracked set and the length of its longest path, measured together. */
export type TrackedIndex = {files: Set<string>; longest: number};

/**
 * Adds `paths` to the index in place. The only writer of `files`, so the set
 * never outgrows the measured length.
 */
export const growIndex = (
  index: TrackedIndex,
  paths: Iterable<string>
): void => {
  for (const file of paths) {
    index.files.add(file);
    index.longest = Math.max(index.longest, file.length);
  }
};

// The longest tracked path starting at `start` that the cited path does not
// go on past. No slice longer than `longest` is tried: a reviewer's value has
// no length limit, and hashing every slice of one stalls the audit.
const longestAt = (
  cited: string,
  start: number,
  {files, longest}: TrackedIndex
): string | undefined => {
  for (
    let end = Math.min(cited.length, start + longest);
    end > start;
    end -= 1
  ) {
    const candidate = cited.slice(start, end);

    if (files.has(candidate) && !CONTINUES_PATH.test(cited.slice(end))) {
      return candidate;
    }
  }

  return undefined;
};

// The longest tracked path at the first of `start`'s spellings that has one.
const longestFrom = (
  cited: string,
  start: number,
  tracked: TrackedIndex
): string | undefined => {
  for (const from of startsAt(cited, start)) {
    const found = longestAt(cited, from, tracked);

    if (found !== undefined) return found;
  }

  return undefined;
};

// A word that reads as a path: it holds a folder separator or an extension.
const PATH_WORD = /^[\p{L}\p{M}\p{N}._/$~+-]*(?:\/|\.[\p{L}\p{N}])/u;

/**
 * The tracked file a cited value names: the earliest place a tracked path
 * starts, taking the longest one there. Matching the files that exist needs
 * no rule for where a path ends, which a spelling the rules did not foresee
 * (quotes around a name with a space, a location note inside them) defeats.
 * The first word that reads as a path, or a bare name a note follows, ends the
 * search: an untracked one keeps its own key rather than taking a tracked file
 * its note names. A quoted value names a path only at its start, past any
 * location words: `"Copy of README.md"` is one name, not its tracked tail.
 */
export const trackedPath = (
  cited: string,
  tracked: TrackedIndex | undefined
): string | undefined => {
  if (tracked === undefined) return undefined;

  const value = cited.replaceAll(REDUNDANT_SEPARATORS, '/');
  const {isQuoted, unwrapped} = unwrap(value);

  if (isQuoted) {
    const inner = unwrapped
      .replace(LEADING_LOCATION, '')
      .replace(BEFORE_PATH, '');

    return longestFrom(inner, 0, tracked);
  }

  const bareName = BARE_FIRST_NAME.exec(unwrapped)?.[0];

  for (let start = 0; start < value.length; start += 1) {
    const isPathStart =
      start === 0 || !PATH_CHARACTER.test(value.charAt(start - 1));

    const found = isPathStart ? longestFrom(value, start, tracked) : undefined;

    if (found !== undefined) return found;

    const isFirstPath =
      isPathStart &&
      (PATH_WORD.test(value.slice(start)) ||
        (bareName !== undefined && value.startsWith(bareName, start)));

    if (isFirstPath) return undefined;
  }

  return undefined;
};

type ListingContext = Pick<FlowContext, 'base' | 'effects' | 'root'>;

// The paths every command lists, or undefined when any of them fails.
const listPaths = (
  {effects, root}: ListingContext,
  commands: readonly (readonly string[])[]
): ReadonlySet<string> | undefined => {
  const results = commands.map((args) =>
    effects.run('git', ['-C', root, ...args], {
      timeoutSeconds: LISTING_TIMEOUT_SECONDS,
    })
  );

  if (results.some(({exitCode}) => exitCode !== 0)) return undefined;

  return new Set(results.flatMap(({stdout}) => splitZStream(stdout)));
};

const branchDiff = (base: string, filters: readonly string[]): string[] =>
  gitZArgs('diff', [
    '--name-only',
    '--no-renames',
    ...filters,
    `${base}...HEAD`,
  ]);

/**
 * The files a finding can name: those `git ls-files` lists and those the
 * branch deleted. Undefined when either listing fails: the checkout does track
 * files, so the caller must not trust a cited path's literal form to decide
 * which findings share a security finding's file.
 */
export const trackedFiles = (
  context: ListingContext
): ReadonlySet<string> | undefined =>
  listPaths(context, [
    gitZArgs('ls-files'),
    branchDiff(context.base, ['--diff-filter=D']),
  ]);

/** Every file the branch changes, which holds those a later commit added. */
export const branchFiles = (
  context: ListingContext
): ReadonlySet<string> | undefined =>
  listPaths(context, [branchDiff(context.base, [])]);

// The path resolved and, when it exists, its real path: a root with a
// trailing slash, or a checkout reached through a symlink, is otherwise
// missed and the next root matches.
const spellings = (file: string): string[] => {
  const normal = path.resolve(file);

  try {
    return [normal, realpathSync(file)];
  } catch {
    return [normal];
  }
};

// A line number or anchor and what follows it.
const LOCATION_SUFFIX = /(?::\d|#L?\d|[,;]? lines? \d).*/u;

// Cuts only in the last segment, so no folder name is read as a location.
const withoutLocation = (file: string): string => {
  const nameStart = file.lastIndexOf('/') + 1;

  return (
    file.slice(0, nameStart) +
    file.slice(nameStart).replace(LOCATION_SUFFIX, '')
  );
};

// A reviewer may cite a file by its absolute path, under the audited
// worktree or under the main checkout, and the fix verifier refuses an
// absolute path. The worktree root is tried first: it sits inside the main
// checkout, so the other order would leave `.claude/worktrees/<name>/` on.
export const repoRelative = (
  {mainRoot, root}: FlowContext,
  cited: string
): string => {
  const file = cited.trim();
  // Quotes or location text would hide an absolute path from the check below.
  // A note this leaves on an extensionless name is cut again at comparison.
  const {isQuoted, unwrapped} = unwrap(file);
  // With no extension to end it, only a location ends the path: a cut at the
  // first space would break `OneDrive - Acme` or `bin/Build Script`.
  const named =
    EXTENSION_PATH.test(unwrapped) ?
      extensionCut(unwrapped, isQuoted)
    : withoutLocation(unwrapped);

  if (!path.isAbsolute(named)) return file;

  const candidates = spellings(named);

  for (const checkout of [root, mainRoot]) {
    for (const prefix of spellings(checkout)) {
      const inside = candidates.find((candidate) =>
        candidate.startsWith(`${prefix}/`)
      );

      if (inside !== undefined) return inside.slice(prefix.length + 1);
    }
  }

  return file;
};
