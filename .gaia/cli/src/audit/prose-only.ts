/**
 * The mechanical proof that a change is prose only: every changed file is
 * Markdown with unchanged frontmatter and directive comments (the `gaia:` and
 * `gaia-` marker spellings among them) and no text moved across one, or code
 * whose text with comments and meaningless whitespace removed is the same on
 * both sides and whose changed comments carry no directive. The Markdown move
 * check compares the segments between directive comments (`isTextMovedAcross`).
 * MDX holds code, so it is not Markdown here. A proof the scanners cannot give
 * is a refusal, never a pass: a wrong "prose only" lets a code change commit as
 * a prose fix.
 */
import {stripShell} from './comment-strip-shell.js';
import {stripYaml} from './comment-strip-yaml.js';
import type {Stripped} from './comment-strip.js';
import {stripScript} from './comment-strip.js';

/** Comment text a tool parses: changing it changes behavior. */
const DIRECTIVE =
  /eslint-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck|check)|shellcheck\s+(?:disable|enable|source|shell)|prettier-ignore|(?:istanbul|c8|v8)\s+ignore|biome-ignore|oxlint-|@vitest-environment|@jsx|webpack[A-Z]|sourceMappingURL|gaia-lint-ignore|gaia:maintainer-only|\w:\s*(?:ignore|skip|disable)\b|\bnosem(?:grep)?\b|\bNOSONAR\b|kics-scan|\b(?:lgtm|codeql)\s*\[|\w-ignore\b|actionlint\s+ignore|\w(?:lint|check)[-:\s]*(?:disable|enable|ignore|allow)|\bnoqa\b|gitleaks:allow|pragma:\s*allowlist|renovate:|bats\s+(?:test|file)_tags|sanctioned copy of|subset of|knip-ignore|@refresh|^\/\/\/\s*<(?:reference|amd-)|[#@]__(?:PURE|NO_SIDE_EFFECTS)__|^\/\*\s*(?:eslint(?:-env)?\s|globals?\s|exported\s)/;

/** JSDoc a JavaScript file's type check reads. */
const JSDOC_TYPE =
  /@(?:type|typedef|template|satisfies|import|callback)\b|@(?:param|returns?|property|prop|this|enum)\s*\{/;

const JAVASCRIPT_FAMILY = /\.(?:js|jsx|mjs|cjs)$/;
const SCRIPT_FAMILY = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SHELL_FAMILY = /\.(?:sh|bash|bats)$/;
const YAML_FAMILY = /\.(?:yml|yaml)$/;
// JSX text may hold `//` that is rendered, not a comment, and the scanner does
// not track it, so a file with a closing or self-closing tag is refused.
const JSX_FAMILY = /\.(?:tsx|jsx|js)$/;
const JSX_TAG = /<\/(?:[a-z_][\w.:-]*)?\s*>|\/>/i;

// Directives that cover a whole file or their own line, so the number of lines
// down to the next code changes nothing. A directive not named here keeps its
// gap, which refuses rather than passes one that binds to the next line.
const GAP_FREE_DIRECTIVE =
  /(?:eslint|oxlint|stylelint)-(?:disable|enable)(?!-next-line)|@ts-(?:nocheck|check)|@vitest-environment|@jsx|@refresh|sourceMappingURL|gaia:maintainer-only|bats\s+file_tags|\bnoqa\b|gitleaks:allow|pragma:\s*allowlist(?!\s+nextline)|^\/\/\/\s*<(?:reference|amd-)|^\/\*\s*(?:eslint(?:-env)?\s|globals?\s|exported\s)/g;
// A value-set marker trailing its declaration covers that line only.
const VALUE_SET_MARKER = /sanctioned copy of|subset of/g;

// A whole-line `{/* … */}` is a comment even inside JSX. Any other comment line
// counts as one only above a statement, since JSX text may start the same way.
const JSX_COMMENT_LINE = /^\{\/\*(?:(?!\*\/).)*\*\/\}$/;
const COMMENT_LINE = /^(?:\/\/|\/\*|\*)/;
// Each is code-shaped past its keyword, so a line of prose does not match.
const STATEMENT_STARTS = [
  /^(?:async )?function \w+ ?[(<]/,
  /^(?:const|let|var) (?:[$\w]+ ?[:=]|[[{])/,
  /^(?:type|interface) \w+ ?[<={]/,
  /^export (?:default |\{)/,
  /^import ["'*{\w]/,
  /^if ?\(/,
  /^return(?: ?[(;<]|$)/,
];

const isStatementStart = (line: string): boolean => {
  const code = line.replace(/^export (?!default |\{)/, '');

  return STATEMENT_STARTS.some((pattern) => pattern.test(code));
};

/**
 * A JSX file's lines with the provable comment lines and blank lines taken out:
 * what is left holds all code and all text the scanner may mistake for a comment.
 */
const jsxResidue = (text: string): string => {
  const kept: string[] = [];
  let nextCode = '';

  for (const line of text.split('\n').toReversed()) {
    const trimmed = line.trim();

    const isProvenComment =
      trimmed === '' ||
      JSX_COMMENT_LINE.test(trimmed) ||
      (COMMENT_LINE.test(trimmed) && isStatementStart(nextCode));

    if (!isProvenComment) {
      if (!COMMENT_LINE.test(trimmed)) nextCode = trimmed;
      kept.push(line);
    }
  }

  return kept.join('\n');
};

const stripperFor = (
  file: string
): ((text: string) => Stripped | undefined) | undefined => {
  if (SCRIPT_FAMILY.test(file)) return stripScript;
  if (SHELL_FAMILY.test(file)) return stripShell;
  if (YAML_FAMILY.test(file)) return stripYaml;

  return undefined;
};

const isDirective = (file: string, comment: string): boolean =>
  DIRECTIVE.test(comment) ||
  (JAVASCRIPT_FAMILY.test(file) && JSDOC_TYPE.test(comment));

const isBoundToNextLine = (comment: string, placement: string): boolean => {
  const rest = comment.replaceAll(GAP_FREE_DIRECTIVE, ' ');

  return DIRECTIVE.test(
    placement.startsWith('true:') ?
      rest.replaceAll(VALUE_SET_MARKER, ' ')
    : rest
  );
};

/**
 * A side's directive comments, each keyed by its anchor and placement, since a
 * directive applies to the code beside it: the same text moved past code or
 * onto or off a code line is a change. One that binds to the next line is keyed
 * by its gap too, so moving it nearer to or farther from the code below it is.
 */
const directiveKeys = (file: string, stripped: Stripped): string[] =>
  stripped.comments
    .flatMap((comment, index) =>
      isDirective(file, comment) ?
        [
          [
            stripped.anchors[index],
            stripped.placements[index],
            isBoundToNextLine(comment, stripped.placements[index] ?? '') ?
              stripped.gaps[index]
            : '',
            comment,
          ].join('\u0000'),
        ]
      : []
    )
    .toSorted((left, right) => left.localeCompare(right));

const blockAtStart = (body: string): string =>
  /^---\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/.exec(body)?.[0] ?? '';

// Tools read Markdown frontmatter: an agent's tools and model, a rule's paths.
// Loaders may or may not skip leading blank lines and spaces, so the block is
// read both ways and a change to either reading counts. A byte order mark
// alone precedes the opening line in both.
const frontmatterOf = (text = ''): string => {
  const body = text.codePointAt(0) === 0xfe_ff ? text.slice(1) : text;

  return [blockAtStart(body), blockAtStart(body.trimStart())].join('\u0000');
};

// Directive spellings only Markdown tools use, and the markers GAIA's own tools
// read (generated regions, audit remits, ledger keys).
const MARKDOWN_DIRECTIVE =
  /markdownlint-|^<!--\s*#?(?:end)?region\b|^<!--\s*gaia[:-]/;

type MarkdownDirectives = {
  /** Each directive comment in order, with its placement and its gap. */
  keys: string[];
  /** The non-blank lines before, between and after the directive comments. */
  segments: string[][];
};

const markdownDirectives = (text = ''): MarkdownDirectives => {
  const lines = text.split('\n');
  const keys: string[] = [];
  const segments: string[][] = [];
  let from = 0;

  const addSegment = (to: number): void => {
    segments.push(
      text
        .slice(from, to)
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
    );
  };

  for (const match of text.matchAll(/<!--[\s\S]*?-->/g)) {
    const [comment] = match;

    if (DIRECTIVE.test(comment) || MARKDOWN_DIRECTIVE.test(comment)) {
      addSegment(match.index);
      from = match.index + comment.length;

      const line = text.slice(0, match.index).split('\n').length - 1;
      const isAlone = lines[line]?.trim() === comment;
      const below = line + comment.split('\n').length;
      const gap =
        isBoundToNextLine(comment, `${!isAlone}:`) ?
          lines.slice(below).findIndex((candidate) => candidate.trim() !== '')
        : '';

      keys.push([isAlone, gap, comment].join('\u0000'));
    }
  }

  addSegment(text.length);

  return {keys, segments};
};

// Fences, table separators, rules and lone HTML tags repeat all over a page and
// hold no text, so one removed here and added there says nothing moved.
const TEXTLESS_LINE =
  /^(?:[^\p{L}\p{N}]*|(?:```|~~~).*|<\/?[a-z][\w-]*(?:\s[^<>]*)?>)$/iu;

/**
 * Whether text crossed a directive comment, given both sides hold the same
 * ones: a line of text one segment lost and another gained, or, for a line
 * reworded on the way, one segment shrinking as its neighbour grows with both
 * changes touching the comment between them. Edits away from the comment are a
 * separate delete and add, so a reworded line moved from there is not caught.
 */
const isTextMovedAcross = (before: string[][], after: string[][]): boolean => {
  const gained = new Set<string>();
  const lost = new Set<string>();
  const deltas = before.map((segment, index) => {
    const current = after[index] ?? [];
    const net = new Map<string, number>();

    for (const line of current) net.set(line, (net.get(line) ?? 0) + 1);
    for (const line of segment) net.set(line, (net.get(line) ?? 0) - 1);

    for (const [line, count] of net) {
      if (count > 0) gained.add(line);
      if (count < 0) lost.add(line);
    }

    return current.length - segment.length;
  });

  const isCrossedAt = (index: number): boolean =>
    (deltas[index] ?? 0) * (deltas[index + 1] ?? 0) < 0 &&
    before[index]?.at(-1) !== after[index]?.at(-1) &&
    before[index + 1]?.[0] !== after[index + 1]?.[0];

  return (
    deltas.some((_delta, index) => isCrossedAt(index)) ||
    [...gained].some((line) => lost.has(line) && !TEXTLESS_LINE.test(line))
  );
};

/** One changed file, as the proof reads it: undefined text is an absent side. */
export type ProseCandidate = {
  after: string | undefined;
  before: string | undefined;
  /** Passes a JSX file whose changed lines are provably all comments. */
  canProveJsxComments?: boolean;
  file: string;
};

const whyNotMarkdownProse = (
  file: string,
  before: string | undefined,
  after: string | undefined
): string | undefined => {
  if (frontmatterOf(before) !== frontmatterOf(after)) {
    return `${file} changes its frontmatter`;
  }

  const old = markdownDirectives(before);
  const current = markdownDirectives(after);

  if (old.keys.join('\n') !== current.keys.join('\n')) {
    return `${file} changes a directive comment`;
  }

  return isTextMovedAcross(old.segments, current.segments) ?
      `${file} moves text across a directive comment`
    : undefined;
};

/** Why one changed file is not prose only, or undefined when it is. */
export const whyNotProse = ({
  after,
  before,
  canProveJsxComments = false,
  file,
}: ProseCandidate): string | undefined => {
  if (file.endsWith('.md')) return whyNotMarkdownProse(file, before, after);

  // An added or deleted code file is a code change, readable or not.
  if (before === undefined || after === undefined) {
    return `${file} is added or deleted`;
  }

  const strip = stripperFor(file);

  if (strip === undefined) {
    return `${file} is not a file whose comments the proof reads`;
  }

  if (
    JSX_FAMILY.test(file) &&
    (JSX_TAG.test(before) || JSX_TAG.test(after)) &&
    !(canProveJsxComments && jsxResidue(before) === jsxResidue(after))
  ) {
    return `${file} holds JSX, whose comments the proof cannot tell from text`;
  }

  const old = strip(before);
  const current = strip(after);

  if (old === undefined || current === undefined) {
    return `${file} could not be scanned`;
  }

  if (old.code !== current.code) {
    return `${file} changes code`;
  }

  return (
      directiveKeys(file, old).join('\n') ===
        directiveKeys(file, current).join('\n')
    ) ?
      undefined
    : `${file} changes a directive comment`;
};
