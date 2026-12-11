/**
 * The mechanical proof that a change is prose only: every changed file is
 * Markdown with unchanged frontmatter and directive comments (the `gaia:` and
 * `gaia-` marker spellings among them), no fence, rule or other wordless line
 * added, removed or changed beyond its surrounding whitespace, nor a directive
 * moved among them, and no text moved across a directive or a wordless line,
 * or code whose text with comments and meaningless whitespace removed is the
 * same on both sides and whose changed comments carry no directive.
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
  /** The count of words before each directive comment and wordless line. */
  markerOffsets: number[];
  /** The text between directive comments and wordless lines, in order. */
  segments: string[];
  /** The page's wordless lines and directive comments, in order. */
  skeleton: string[];
  /** The page's words outside its directive comments, normalized. */
  words: string[];
};

// A backtick after the opening run makes it inline code, not a fence.
const isFenceLine = (trimmed: string): boolean =>
  trimmed.startsWith('~~~') ||
  (trimmed.startsWith('```') && !trimmed.replace(/^`+/, '').includes('`'));

// A fence line (its info string is not prose) and any line with no letter or
// digit, such as a rule or table separator, carry no word the alignment could
// see move, so each is a marker the text around it may not cross.
const isWordlessLine = (line: string): boolean => {
  const trimmed = line.trim();

  return (
    trimmed !== '' && (isFenceLine(trimmed) || !/[\p{L}\p{N}]/u.test(trimmed))
  );
};

const wordsOf = (text: string): string[] =>
  text
    .split(/\s+/)
    .map((token) => token.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, ''))
    .filter((word) => word !== '');

const markdownDirectives = (text = ''): MarkdownDirectives => {
  const lines = text.split('\n');
  const keys: string[] = [];
  const markerOffsets: number[] = [];
  const segments: string[] = [];
  const skeleton: string[] = [];
  const words: string[] = [];
  let from = 0;

  const addWords = (to: number): void => {
    let segment: string[] = [];

    const closeSegment = (): void => {
      segments.push(segment.join('\n'));
      for (const word of wordsOf(segment.join('\n'))) words.push(word);
      segment = [];
    };

    for (const line of text.slice(from, to).split('\n')) {
      if (isWordlessLine(line)) {
        closeSegment();
        markerOffsets.push(words.length);
        skeleton.push(line.trim());
      } else {
        segment.push(line);
      }
    }

    closeSegment();
  };

  for (const match of text.matchAll(/<!--[\s\S]*?-->/g)) {
    const [comment] = match;

    if (DIRECTIVE.test(comment) || MARKDOWN_DIRECTIVE.test(comment)) {
      addWords(match.index);
      markerOffsets.push(words.length);
      from = match.index + comment.length;

      const line = text.slice(0, match.index).split('\n').length - 1;
      const isAlone = lines[line]?.trim() === comment;
      const below = line + comment.split('\n').length;
      const gap =
        isBoundToNextLine(comment, `${!isAlone}:`) ?
          lines.slice(below).findIndex((candidate) => candidate.trim() !== '')
        : '';

      keys.push([isAlone, gap, comment].join('\u0000'));
      skeleton.push(comment);
    }
  }

  addWords(text.length);

  return {keys, markerOffsets, segments, skeleton, words};
};

// The alignment's memory grows with the square of the words added and removed.
const MAXIMUM_WORD_EDITS = 4000;

/**
 * The index pairs of a longest common subsequence (Myers' O(ND) diff), or
 * undefined past the edit budget.
 */
const alignWords = (
  before: string[],
  after: string[]
): [number, number][] | undefined => {
  const limit = Math.min(before.length + after.length, MAXIMUM_WORD_EDITS);
  const origin = limit + 1;
  // The furthest `before` index reached on each diagonal.
  const reach = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];

  // A row holds the diagonals -edits-1 to edits+1, so diagonal 0 is at edits+1.
  const isInsertion = (
    row: Int32Array,
    diagonal: number,
    edits: number
  ): boolean =>
    diagonal === -edits ||
    (diagonal !== edits &&
      (row[edits + diagonal] ?? 0) < (row[edits + diagonal + 2] ?? 0));

  const backtrack = (): [number, number][] => {
    const pairs: [number, number][] = [];
    let x = before.length;
    let y = after.length;

    for (let edits = trace.length - 1; edits >= 0; edits -= 1) {
      const row = trace[edits] ?? new Int32Array();
      const center = edits + 1;
      const diagonal = x - y;
      const isInserted = isInsertion(row, diagonal, edits);
      const previous = isInserted ? diagonal + 1 : diagonal - 1;
      const previousX = row[center + previous] ?? 0;

      while (x > (isInserted ? previousX : previousX + 1)) {
        x -= 1;
        y -= 1;
        pairs.push([x, y]);
      }

      x = previousX;
      y = previousX - previous;
    }

    return pairs;
  };

  for (let edits = 0; edits <= limit; edits += 1) {
    const live = reach.subarray(origin - edits - 1, origin + edits + 2);
    trace.push(new Int32Array(live));

    for (let diagonal = -edits; diagonal <= edits; diagonal += 2) {
      let x =
        isInsertion(live, diagonal, edits) ?
          (reach[origin + diagonal + 1] ?? 0)
        : (reach[origin + diagonal - 1] ?? 0) + 1;

      while (
        x < before.length &&
        x - diagonal < after.length &&
        before[x] === after[x - diagonal]
      ) {
        x += 1;
      }

      reach[origin + diagonal] = x;

      if (x >= before.length && x - diagonal >= after.length) {
        return backtrack();
      }
    }
  }

  return undefined;
};

const linesOf = (segment = ''): Set<string> =>
  new Set(
    segment
      .split('\n')
      .map((line) => wordsOf(line).join(' '))
      .filter((line) => line !== '')
  );

/**
 * Whether a line left one stretch between markers and arrived in another, given
 * both sides hold the same markers. The alignment misses this when the moved
 * line jumps a longer stretch, since it keeps the longer run.
 */
const isLineMovedAcross = (before: string[], after: string[]): boolean => {
  const old = before.map((segment) => linesOf(segment));
  const current = after.map((segment) => linesOf(segment));

  return old.some((lines, index) =>
    [...lines].some(
      (line) =>
        !current[index]?.has(line) &&
        current.some(
          (arrived, other) =>
            other !== index && arrived.has(line) && !old[other]?.has(line)
        )
    )
  );
};

/**
 * Whether text crossed a marker (a directive comment or a wordless line), given
 * both sides hold the same ones: a whole line moved from one stretch to another,
 * or the two pages' words are aligned and a word kept by the alignment sits
 * before a marker on one side and after it on the other. Reworded and added
 * words are unaligned, so they do not count. The limit: a moved line reworded
 * even slightly can read as a separate delete and add when it keeps no more
 * words than the stretch it jumps. A page changed past the alignment's budget
 * counts as moved.
 */
const isTextMovedAcross = (
  before: MarkdownDirectives,
  after: MarkdownDirectives
): boolean => {
  if (isLineMovedAcross(before.segments, after.segments)) return true;

  const pairs = alignWords(before.words, after.words);

  return (
    pairs === undefined ||
    before.markerOffsets.some((offset, index) => {
      const current = after.markerOffsets[index] ?? 0;

      return pairs.some(([x, y]) => x < offset !== y < current);
    })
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

  if (old.skeleton.join('\n') !== current.skeleton.join('\n')) {
    return `${file} changes a wordless line or where a directive sits among them`;
  }

  return isTextMovedAcross(old, current) ?
      `${file} moves text across a directive comment or a wordless line`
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
