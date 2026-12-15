/** The evidence bar for a refute no person reviews: a challenger's, or the judge's. */

import {gitZArgs, splitZStream} from '../util/git-z.js';
import {
  citedFileLines,
  findVerdict,
  verdictDetail,
} from './challenge-verdict.js';
import {firstSentence} from './comment-format.js';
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

// Each check runs up to three synchronous spawns, so a reply padded with
// path-shaped tokens must not run them per token.
const MAX_CITATIONS_CHECKED = 3;

// The one tracked file a bare basename stands for, or undefined when none or
// two or more have it, since the citation could mean either. The glob
// pathspec keeps the listing to the matches, where a whole-tree listing could
// pass the spawn's output limit in a large repository; the `ls-tree HEAD`
// check after it still requires the file at HEAD.
const resolveBasename = (
  context: FlowContext,
  name: string
): string | undefined => {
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
  const matches = splitZStream(listed.stdout);

  return listed.exitCode === 0 && matches.length === 1 ? matches[0] : undefined;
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

// A bare basename the same reply also cites by one repository path stands for
// that path, even when other tracked files share the name: the reply said
// which. A path outside the audited tree names nothing here.
const pathNamedElsewhere = (
  context: FlowContext,
  name: string,
  elsewhere: string
): string | undefined => {
  const candidates = new Set(
    citedFileLines(elsewhere)
      .map(({file}) => relativeTo(context, file))
      .filter((path) => path.endsWith(`/${name}`) && !isOutsideTree(path))
  );

  return candidates.size === 1 ? [...candidates][0] : undefined;
};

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
// lines. A path outside the audited tree (`~/`, another absolute path), a
// directory, a symlink or an empty file cannot hold the cited line. A bare
// basename stands for the repository path the reply names for it when that
// path is tracked, whether or not it holds the line; otherwise for the one
// tracked file of that name. After a named path that is not tracked, the name
// as written never stands in, since it could mean any file sharing it.
const isCitationResolvable = (
  context: FlowContext,
  {file, line}: {file: string; line: number},
  elsewhere: string
): boolean => {
  const written = relativeTo(context, file);

  if (written === '' || written.includes('/') || written.startsWith('~')) {
    return isTrackedLine(context, written, line);
  }

  const named = pathNamedElsewhere(context, written, elsewhere);
  const namedLines =
    named === undefined ? undefined : trackedLineCount(context, named);

  if (namedLines !== undefined) return line >= 1 && line <= namedLines;

  const resolved =
    resolveBasename(context, written) ??
    (named === undefined ? written : undefined);

  return resolved !== undefined && isTrackedLine(context, resolved, line);
};

/**
 * Whether `text` cites a `file:line` that resolves at HEAD, the bar for a
 * refute no person reviews. A bare basename in `text` also resolves through
 * the one repository path `elsewhere` (the whole reply) cites for it.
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
