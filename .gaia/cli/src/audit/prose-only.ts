/**
 * The mechanical proof that a Markdown change is prose only: unchanged
 * frontmatter (a new `updated:` date aside, where the caller allows it) and
 * directive comments (the `gaia:` and `gaia-` marker
 * spellings among them), no fence, rule or other wordless line added, removed
 * or changed beyond its surrounding whitespace, nor a directive moved among
 * them, no code line or inline code span changed, and no text
 * moved across a directive or a wordless line. Any other
 * file is refused: a comment-only code change takes a scoped review instead,
 * since a wrong "prose only" skips the code review of a change.
 */
import {PAGE_RELATIVE_PATH as GENERATED_LABELS_PAGE} from '../labels/docs.js';
import {
  codeLines,
  inlineCodeOf,
  isFenceLine,
  readFenceLine,
} from './markdown-code.js';

/** Comment text a tool parses: changing it changes behavior. */
export const DIRECTIVE =
  /eslint-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck|check)|shellcheck\s+(?:disable|enable|source|shell)|prettier-ignore|(?:istanbul|c8|v8)\s+ignore|biome-ignore|oxlint-|react-doctor-(?:disable|enable)|@(?:vitest|jest)-environment|node:coverage\s+(?:ignore|disable|enable)|Stryker\s+(?:disable|restore)|@jsx|(?:webpack|turbopack)[A-Z]|sourceMappingURL|gaia-lint-ignore|gaia:maintainer-only|\w:\s*(?:ignore|skip|disable)\b|\bnosem(?:grep)?\b|\bNOSONAR\b|kics-scan|\b(?:lgtm|codeql)\s*\[|\w-ignore\b|actionlint\s+ignore|\w(?:lint|check)[-:\s]*(?:disable|enable|ignore|allow)|\bnoqa\b|gitleaks:allow|pragma:\s*allowlist|renovate:|bats\s+(?:test|file)_tags|sanctioned copy of|subset of|knip-ignore|@refresh|^\/\/\/\s*<(?:reference|amd-)|[#@]__(?:PURE|NO_SIDE_EFFECTS)__|^\/\*\s*(?:eslint(?:-env)?\s|globals?\s|exported\s)/;

// Directives that cover a whole file or their own line, so the number of lines
// down to the next code changes nothing. A directive not named here keeps its
// gap, which refuses rather than passes one that binds to the next line.
const GAP_FREE_DIRECTIVE =
  /(?:eslint|oxlint|stylelint)-(?:disable|enable)(?!-next-line)|@ts-(?:nocheck|check)|@(?:vitest|jest)-environment|@jsx|@refresh|sourceMappingURL|gaia:maintainer-only|bats\s+file_tags|\bnoqa\b|gitleaks:allow|pragma:\s*allowlist(?!\s+nextline)|^\/\/\/\s*<(?:reference|amd-)|^\/\*\s*(?:eslint(?:-env)?\s|globals?\s|exported\s)/g;
// A value-set marker trailing its declaration covers that line only.
const VALUE_SET_MARKER = /sanctioned copy of|subset of/g;

const isBoundToNextLine = (comment: string, placement: string): boolean => {
  const rest = comment.replaceAll(GAP_FREE_DIRECTIVE, ' ');

  return DIRECTIVE.test(
    placement.startsWith('true:') ?
      rest.replaceAll(VALUE_SET_MARKER, ' ')
    : rest
  );
};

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
  /** Each inline code span outside the code lines, in order. */
  inlineCode: string[];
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

// A fence line (its info string is not prose), in a blockquote or list item or
// not, and any line with no letter or
// digit, such as a rule or table separator, carry no word the alignment could
// see move, so each is a marker the text around it may not cross.
const isWordlessLine = (line: string): boolean => {
  const trimmed = line.trim();

  return (
    trimmed !== '' &&
    (isFenceLine(readFenceLine(line).trimmed) || !/[\p{L}\p{N}]/u.test(trimmed))
  );
};

const wordsOf = (text: string): string[] =>
  text
    .split(/\s+/)
    .map((token) => token.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, ''))
    .filter((word) => word !== '');

const markdownDirectives = (
  text = '',
  {isWordlessMarker = true} = {}
): MarkdownDirectives => {
  const lines = text.split('\n');
  const fenced = codeLines(lines);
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

    const first = text.slice(0, from).split('\n').length - 1;

    for (const [index, line] of text.slice(from, to).split('\n').entries()) {
      const isFenced = fenced.has(first + index);

      if (isWordlessMarker && (isFenced || isWordlessLine(line))) {
        closeSegment();
        markerOffsets.push(words.length);
        // A fenced line is code, so it must stay byte-identical.
        skeleton.push(isFenced ? line : line.trim());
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

  const inlineCode = inlineCodeOf(lines, fenced);

  return {inlineCode, keys, markerOffsets, segments, skeleton, words};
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

/**
 * Whether a page's directive comments differ, or text crossed one. Unlike the
 * prose-only proof, this leaves fences and other wordless lines free to change.
 */
export const isDirectiveChanged = (
  before: string | undefined,
  after: string | undefined
): boolean => {
  const options = {isWordlessMarker: false};
  const old = markdownDirectives(before, options);
  const current = markdownDirectives(after, options);

  return (
    old.keys.join('\n') !== current.keys.join('\n') ||
    // The alignment has a size budget, so a page with no directive skips it.
    (old.keys.length > 0 && isTextMovedAcross(old, current))
  );
};

// A top-level line only, its value a plain date on both sides: a line holding
// anything else is compared as written.
const UPDATED_LINE = /^updated: (['"]?)\d{4}-\d{2}-\d{2}\1[ \t]*$/gm;

const withoutUpdatedDate = (frontmatter: string): string =>
  frontmatter.replaceAll(UPDATED_LINE, 'updated:');

const whyNotMarkdownProse = ({
  after,
  before,
  file,
  isUpdatedDateAllowed = false,
}: ProseCandidate): string | undefined => {
  const [oldFrontmatter, currentFrontmatter] = [before, after].map((text) =>
    isUpdatedDateAllowed ?
      withoutUpdatedDate(frontmatterOf(text))
    : frontmatterOf(text)
  );

  if (oldFrontmatter !== currentFrontmatter) {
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

  if (old.inlineCode.join('\n') !== current.inlineCode.join('\n')) {
    return `${file} changes inline code`;
  }

  return isTextMovedAcross(old, current) ?
      `${file} moves text across a directive comment or a wordless line`
    : undefined;
};

/** One changed file, as the proof reads it: undefined text is an absent side. */
export type ProseCandidate = {
  after: string | undefined;
  before: string | undefined;
  file: string;
  /** A new date in the frontmatter's `updated:` line counts as no change. */
  isUpdatedDateAllowed?: boolean;
};

// Folders whose Markdown tests compare against.
export const TEST_DATA_FOLDER =
  /(?:^|\/)(?:[\w-]*fixtures?|__\w+__|tests?|specs?|testdata|snapshots?|e2e)\//i;

// Markdown that tests compare against or release tooling parses, so its wording
// is behavior.
const DATA_MARKDOWN = [TEST_DATA_FOLDER, /(?:^|\/)CHANGELOG\.md$/i];

/** Why one changed file is not prose only, or undefined when it is. */
export const whyNotProse = (candidate: ProseCandidate): string | undefined => {
  const {file} = candidate;

  if (!file.endsWith('.md')) return `${file} is not Markdown`;

  // `labels docs --check` compares the page's generated span against
  // `.gaia/labels.json`.
  return (
      file === GENERATED_LABELS_PAGE ||
        DATA_MARKDOWN.some((pattern) => pattern.test(file))
    ) ?
      `${file} is Markdown that code reads as data`
    : whyNotMarkdownProse(candidate);
};
