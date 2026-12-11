// Block parsing and literal extraction for the cross-file cleanse candidate
// script, which imports `parseBlocks` from here, and for the prose-neighbours
// script, which imports `literalsOf` and `helpLinesOf`.
//
// Help text is found by name: the body of a function or value named for usage
// or help, a heredoc whose delimiter says so, and any line holding `usage:`. A
// string printed some other way is not read.

// Blocks: YAML frontmatter is skipped; a fenced code block is one block; a
// heading is its own block and carries no literals; each top-level list item
// with its continuation lines is one block; each table row is one block;
// otherwise a run of non-blank lines is one block. A line holding only a
// maintainer-only start or end marker comment is not content, and a block
// between the markers carries maintainer_only: true.
//
// Literals: the trimmed, whitespace-collapsed text of each inline code span
// and each non-blank fenced line, kept at 3 or more characters containing a
// digit, a space, or one of / . - _ = $ : ; repo-style paths in prose (a token
// with a slash ending in .sh, .md, .mjs, .json, .yml or .bats); and numbers
// with a unit in prose (500 lines, 72h, 30 days), normalized to number plus
// unit. Document frequency (df) is the number of scanned files carrying it.

// One alternation, never the start or end marker spelled whole: the release
// leak check refuses either full marker string in any shipped file.
const MARKER_LINE = /^<!--\s*gaia:maintainer-only:(start|end)\s*-->$/;
const markerKind = (trimmedLine) => MARKER_LINE.exec(trimmedLine)?.[1];
const UNIT_PATTERN =
  '(?:lines?|words?|tokens?|chars?|characters?|days?|hours?|h|minutes?|mins?|seconds?|secs?|ms|s|files?|clusters?|bytes?|kb|mb|rounds?|attempts?|entries|items?|members?|pages?|sentences?|steps?|issues?|times)';

const collapse = (text) => text.replace(/\s+/g, ' ').trim();
const DISTINCTIVE = /[\d\s/.\-_=$:]/;
const isLiteral = (text) => text.length >= 3 && DISTINCTIVE.test(text);

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const fenceRun = (line) => {
  const match = FENCE.exec(line);
  return match && { char: match[1][0], length: match[1].length, rest: match[2] };
};
// A fence closes only on a run of the same character, at least as long as the
// opener, with nothing after it: a longer outer fence holds shorter ones.
const closesFence = (line, opener) => {
  const run = fenceRun(line);
  return Boolean(
    run && run.char === opener.char && run.length >= opener.length && run.rest.trim() === '',
  );
};
const HEADING = /^\s{0,3}#{1,6}(\s|$)/;
const TOP_LIST_ITEM = /^ {0,1}([-*+]|\d+[.)])\s/;
const TABLE_ROW = /^\s*\|/;
const TABLE_SEPARATOR = /^\s*\|[\s|:-]*\|?\s*$/;
const CODE_SPAN = /(`+)([^`]+?)\1(?!`)/g;
const BARE_PATH = new RegExp(
  '(?:^|[\\s(\\[<"\'*])((?:[\\w.@~$-]+/)+[\\w.@-]+\\.(?:sh|md|mjs|json|yml|bats))(?=$|[\\s)\\]>,;:"\'*.])',
  'g',
);
const NUMBER_UNIT = new RegExp(
  `(?<![\\w.#])(\\d+(?:\\.\\d+)?)\\s?(${UNIT_PATTERN})(?![\\w])`,
  'gi',
);

const normalizeUnit = (unit) => {
  const lower = unit.toLowerCase();
  if (lower === 's' || lower === 'ms') return lower;
  if (lower === 'entries') return 'entry';
  return lower.replace(/s$/, '');
};

export const literalsOf = (lines) => {
  const found = new Set();
  const add = (text) => {
    const value = collapse(text);
    if (isLiteral(value)) found.add(value);
  };
  const prose = [];
  let fence = null;
  for (const line of lines) {
    if (fence === null && fenceRun(line)) {
      fence = fenceRun(line);
    } else if (fence !== null && closesFence(line, fence)) {
      fence = null;
    } else if (fence !== null) {
      add(line);
    } else {
      prose.push(line);
    }
  }
  const text = prose.join(' ');
  for (const span of text.matchAll(CODE_SPAN)) add(span[2]);
  const outsideSpans = text.replace(CODE_SPAN, ' ');
  for (const bare of outsideSpans.matchAll(BARE_PATH)) add(bare[1]);
  for (const number of outsideSpans.matchAll(NUMBER_UNIT)) {
    add(`${number[1]} ${normalizeUnit(number[2])}`);
  }
  const percents = outsideSpans.matchAll(/(?<![\w.#])(\d+(?:\.\d+)?)%/g);
  for (const percent of percents) add(`${percent[1]}%`);
  return found;
};

// A function, value or heredoc delimiter named for usage or help: the name ends
// there, or in `text`, `message`, `Screen`, `_and_exit` or `_EOF`, so `helpFor`
// and `helper` are not read.
const HELP_NAME =
  '[A-Za-z0-9_]*(?:[Uu]sage|USAGE|[Hh]elp|HELP)(?:_?(?:TEXT|Text|text|MESSAGE|Message|message|Screen|screen)|_and_exit|_EOF)?(?![A-Za-z0-9_])';
// A `usage: Type;` annotation or object member, which is code.
const USAGE_ANNOTATION = /^\s*(?:readonly\s+)?usage\??:\s*[\w.<>[\]| ]+[;,]?\s*$/;
const HELP_FUNCTION = new RegExp(
  `^(\\s*)(?:(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s+${HELP_NAME}\\s*\\(|${HELP_NAME}\\s*\\(\\)\\s*\\{)`,
);
const HELP_VALUE = new RegExp(
  `^(\\s*)(?:(?:export|const|let|var|readonly|local)\\s+)*${HELP_NAME}\\s*=\\s*(.*)$`,
);
const HELP_HEREDOC = new RegExp(`<<-?\\s*['"]?(${HELP_NAME})['"]?`);

/** Matches the line closing a help value that `opening` starts, or null when it closes itself. */
const valueCloser = (indent, opening) => {
  const closesAtEnd = (line) => line.trim() === '' || /;\s*$/.test(line);
  // `$(cat <<'EOF'`: the value is the heredoc body, closed by its delimiter.
  const heredoc = /<<-?\s*['"]?(\w+)['"]?\s*$/.exec(opening);
  if (heredoc !== null) return (line) => line.trim() === heredoc[1];
  const quote = opening[0];
  if (quote === '`' || quote === "'" || quote === '"') {
    if (opening.indexOf(quote, 1) === -1) return (line) => line.includes(quote);
    // A string closed on its first line, then concatenated or listed.
    return /[+,]\s*$/.test(opening) ? closesAtEnd : null;
  }
  const closesAtIndent = (line) => new RegExp(`^${indent}[\\])}]`).test(line);
  if (quote === '[' || quote === '(') {
    return /[\])];?\s*$/.test(opening) ? null : closesAtIndent;
  }
  // An object, or an arrow body, left open on its first line.
  if (/[{([]\s*$/.test(opening)) return closesAtIndent;
  // A template literal opened after something else.
  if ((opening.match(/`/g)?.length ?? 0) % 2 === 1) return (line) => line.includes('`');
  // Only a value that visibly continues spans lines; a shell `help=false` ends here.
  if (opening !== '' && !/(?:=>|[=+?:&|,])\s*$/.test(opening)) return null;
  return closesAtEnd;
};

/** The 1-based numbers of the lines that are help text. */
export const helpLinesOf = (content) => {
  const found = new Set();
  let closes = null;
  content.split('\n').forEach((line, index) => {
    if (closes !== null) {
      found.add(index + 1);
      if (closes(line)) closes = null;
      return;
    }
    const heredoc = HELP_HEREDOC.exec(line);
    const declared = HELP_FUNCTION.exec(line);
    const value = HELP_VALUE.exec(line);
    if (heredoc !== null) {
      closes = (next) => next.trim() === heredoc[1];
    } else if (declared !== null) {
      const indent = declared[1];
      if (!/\{.*\}\s*;?\s*$/.test(line)) closes = (next) => next.startsWith(`${indent}}`);
    } else if (value !== null) {
      closes = valueCloser(value[1], value[2]);
    } else if (!/\busage:/i.test(line) || USAGE_ANNOTATION.test(line)) {
      return;
    }
    found.add(index + 1);
  });
  return found;
};

export const parseBlocks = (content) => {
  const lines = content.split('\n');
  const blocks = [];
  let maintainerOnly = false;
  let start = 0;
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
    if (close > 0) start = close + 1;
  }
  const push = (from, to) => {
    let end = to;
    while (end > from && lines[end].trim() === '') end -= 1;
    const slice = lines.slice(from, end + 1);
    const literals = literalsOf(slice);
    if (literals.size === 0) return;
    blocks.push({
      endLine: end + 1,
      literals,
      maintainerOnly,
      startLine: from + 1,
      text: slice.join('\n'),
    });
  };
  const isBoundary = (line) =>
    line.trim() === '' ||
    HEADING.test(line) ||
    FENCE.test(line) ||
    TABLE_ROW.test(line) ||
    TOP_LIST_ITEM.test(line) ||
    MARKER_LINE.test(line.trim());
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    const kind = trimmed === '' ? undefined : markerKind(trimmed);
    const opener = fenceRun(line);
    if (trimmed === '') {
      i += 1;
    } else if (kind) {
      maintainerOnly = kind === 'start';
      i += 1;
    } else if (HEADING.test(line)) {
      i += 1;
    } else if (opener) {
      let j = i + 1;
      while (j < lines.length) {
        if (closesFence(lines[j], opener)) break;
        j += 1;
      }
      push(i, Math.min(j, lines.length - 1));
      i = j + 1;
    } else if (TABLE_ROW.test(line)) {
      if (!TABLE_SEPARATOR.test(line)) push(i, i);
      i += 1;
    } else if (TOP_LIST_ITEM.test(line)) {
      let j = i + 1;
      let fence = null;
      let last = i;
      while (j < lines.length) {
        const next = lines[j];
        const run = fenceRun(next);
        if (fence !== null) {
          if (closesFence(next, fence)) fence = null;
          last = j;
        } else if (next.trim() === '') {
          const following = lines.slice(j + 1).findIndex((x) => x.trim() !== '');
          if (following < 0 || !/^\s+\S/.test(lines[j + 1 + following])) break;
        } else if (markerKind(next.trim())) {
          break;
        } else if (/^\s+\S/.test(next)) {
          if (run) fence = run;
          last = j;
        } else if (isBoundary(next)) {
          break;
        } else {
          last = j;
        }
        j += 1;
      }
      push(i, last);
      i = last + 1;
    } else {
      let j = i + 1;
      while (j < lines.length && !isBoundary(lines[j])) j += 1;
      push(i, j - 1);
      i = j;
    }
  }
  return blocks;
};
