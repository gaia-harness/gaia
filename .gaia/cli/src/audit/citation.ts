/** The evidence bar for a refute no person reviews: a challenger's, or the judge's. */

import {gitZArgs, splitZStream} from '../util/git-z.js';
import {
  citedFileLines,
  findVerdict,
  namedPaths,
  verdictDetail,
} from './challenge-verdict.js';
import {firstSentence} from './comment-format.js';
import {comparableFile} from './run-security.js';
import type {FlowContext} from './state.js';

/** The part of a verdict line the record and the PR comment keep. */
export const VERDICT_TEXT_LIMIT = 600;

export const challengerKeywords = [
  'DOWNGRADE',
  'REFUTED',
  'REQUIREMENT-CONFLICT',
  'STANDS',
] as const;

const CITATION_READ_TIMEOUT_SECONDS = 30;

// Each check runs synchronous spawns (`ls-files` for a bare basename the reply
// names no path for, then `ls-tree` and `cat-file`, for each path the reply
// names for it up to this many, again in its compared spelling when that
// differs and the path as written is not a regular file at HEAD), each
// bounded by the read timeout, so a reply padded with path-shaped tokens must
// not run them per token.
const MAX_CITATIONS_CHECKED = 3;

/**
 * The tracked files a bare basename, or a path's trailing segments, can stand
 * for; undefined when git cannot list them. The glob pathspec keeps the listing
 * to the matches, where a whole-tree listing could pass the spawn's output
 * limit in a large repository.
 */
export const filesNamed = (
  context: FlowContext,
  name: string
): string[] | undefined => {
  const literal = name.replaceAll(/[*?[\]\\]/g, String.raw`\$&`);
  const listed = context.effects.run(
    'git',
    [
      '-C',
      context.root,
      ...gitZArgs('ls-files', [
        '--with-tree=HEAD',
        '--',
        `:(glob)**/${literal}`,
      ]),
    ],
    {timeoutSeconds: CITATION_READ_TIMEOUT_SECONDS}
  );

  return listed.exitCode === 0 ? splitZStream(listed.stdout) : undefined;
};

// The one tracked file `name` stands for; undefined when none has it, two or
// more do, or git cannot list them.
const resolveBasename = (
  context: FlowContext,
  name: string
): string | undefined => {
  const matches = filesNamed(context, name) ?? [];

  return matches.length === 1 ? matches[0] : undefined;
};

// `~/`, an absolute path, or one that climbs out with `..`.
const isOutsideTree = (relative: string): boolean =>
  relative.startsWith('/') ||
  relative.startsWith('~') ||
  relative.split('/').includes('..');

const relativeTo = (context: FlowContext, file: string): string =>
  file.startsWith(`${context.root}/`) ?
    file.slice(context.root.length + 1)
  : file.replace(/^\.\//, '');

// Every path the same reply names that ends in `/<name>`, with or without a
// `:line`, outside the audited tree included, and every `./<name>` or absolute
// path that spells the top-level `<name>`: a reply that names any path for a
// bare basename has said which file it means, so the name never falls to
// another file of that name.
const pathsNamedElsewhere = (
  context: FlowContext,
  name: string,
  elsewhere: string
): string[] => [
  ...new Set(
    namedPaths(elsewhere)
      .map((file) => relativeTo(context, file))
      .filter((path) => path === name || path.endsWith(`/${name}`))
  ),
];

// How many lines `relative` holds when it is a regular file at HEAD, else
// undefined. An empty file holds none.
const trackedLineCount = (
  context: FlowContext,
  relative: string
): number | undefined => {
  if (relative === '' || isOutsideTree(relative)) return undefined;

  const listed = context.effects.run(
    'git',
    ['-C', context.root, 'ls-tree', 'HEAD', '--', relative],
    {timeoutSeconds: CITATION_READ_TIMEOUT_SECONDS}
  );

  // `100644 blob <sha>\t<path>` or `100755 ...`: a regular file, never a tree
  // (`040000`) or a symlink (`120000`), whose content is not a line of source.
  if (listed.exitCode !== 0 || !/^100(?:644|755) blob /.test(listed.stdout)) {
    return undefined;
  }

  const shown = context.effects.run(
    'git',
    ['-C', context.root, 'cat-file', 'blob', `HEAD:${relative}`],
    {timeoutSeconds: CITATION_READ_TIMEOUT_SECONDS}
  );

  if (shown.exitCode !== 0) return undefined;

  return shown.stdout === '' ?
      0
    : shown.stdout.replace(/\n$/, '').split('\n').length;
};

const isTrackedLine = (
  context: FlowContext,
  relative: string,
  line: number
): boolean => line >= 1 && line <= (trackedLineCount(context, relative) ?? 0);

// Whether `file` is a regular tracked file at HEAD with at least `line`
// lines. A path outside the audited tree, a directory, a symlink or an empty
// file cannot hold the cited line. A bare basename stands for the path the
// reply names for it, never another file of that name: it resolves only when
// every path the reply names for it spells one file and that file holds the
// line; when the reply names none, it stands for the one tracked file of that
// name, and two or more such files leave it unresolved.
const isCitationResolvable = (
  context: FlowContext,
  {file, line}: {file: string; line: number},
  elsewhere: string
): boolean => {
  const written = relativeTo(context, file);

  // Bare-ness is read from the token as the reply wrote it: `./name` or an
  // absolute path into the tree names one file, not any file of that name.
  if (written === '' || file.includes('/') || file.startsWith('~')) {
    return isTrackedLine(context, written, line);
  }

  const named = pathsNamedElsewhere(context, written, elsewhere);

  if (named.length > 0) {
    // Spellings of one file (a diff's `b/` prefix) count as one path, but a
    // tracked spelling is looked up as written: a real top-level `a/` or `b/`
    // folder is a different file from the path without it.
    const isOneFile =
      named.length <= MAX_CITATIONS_CHECKED &&
      new Set(named.map((path) => comparableFile(path))).size === 1;
    const lineCounts =
      isOneFile ?
        new Map(
          named.map((path) => {
            const compared = comparableFile(path);
            const asWritten = trackedLineCount(context, path);

            return asWritten !== undefined || compared === path ?
                [path, asWritten]
              : [compared, trackedLineCount(context, compared)];
          })
        )
      : new Map<string, number | undefined>();
    const [only, ...others] = lineCounts.values();

    return (
      others.length === 0 && only !== undefined && line >= 1 && line <= only
    );
  }

  const resolved = resolveBasename(context, written);

  return resolved !== undefined && isTrackedLine(context, resolved, line);
};

/**
 * Whether `text` cites a `file:line` that resolves at HEAD, the bar for a
 * refute no person reviews. A bare basename in `text` resolves through the
 * one file `elsewhere` (the whole reply) names for it, with or without a
 * line, or, when it names none, through the one tracked file of that name.
 */
export const citesResolvableFileLine = (
  context: FlowContext,
  text: string,
  elsewhere = ''
): boolean =>
  citedFileLines(text)
    .slice(0, MAX_CITATIONS_CHECKED)
    .some((citation) => isCitationResolvable(context, citation, elsewhere));

/**
 * `reply` with a refute that cites no usable `file:line` turned into a STANDS. The
 * citation must name a file at HEAD and a line within it, and sit in the first
 * sentence of the text the record keeps.
 */
export const requireCitation = (
  context: FlowContext,
  reply: string
): string => {
  const verdict = findVerdict(reply, challengerKeywords);

  if (verdict?.keyword !== 'REFUTED') return reply;

  const kept = verdict.line.slice(0, VERDICT_TEXT_LIMIT);
  // The summary comment shows only the first sentence of the reason, so the
  // citation must sit there. A cut inside a token could turn `b.ts:123` into
  // `b.ts:1`, so a token the limit cut is dropped.
  const isCutMidToken =
    verdict.line.length > VERDICT_TEXT_LIMIT &&
    /\S/.test(verdict.line.charAt(VERDICT_TEXT_LIMIT));
  const detail = verdictDetail(verdict.keyword, kept);
  const shown = firstSentence(
    isCutMidToken ? detail.slice(0, detail.lastIndexOf(' ') + 1) : detail
  );

  if (citesResolvableFileLine(context, shown, reply)) return reply;

  return `STANDS: a refute with no file:line in its first sentence that resolves at HEAD: ${verdict.line}`;
};
