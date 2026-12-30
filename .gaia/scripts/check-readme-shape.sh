#!/usr/bin/env bash
# check-readme-shape.sh: fail when the root README.md has a paragraph, list
# item, table cell or section over its word limit, so the page cannot grow dense
# one edit at a time. The limits are the docs site's own.
#
# Usage: check-readme-shape.sh [--root <dir>]   (default: this script's repository)
#
# Exit 0 clean; 1 on a finding, a raw HTML table or list, or a README.md that is
# missing or holds no words; 2 on a usage error. A host without node fails.
#
# Headings, images, link targets, HTML tags, HTML comments and fenced code are
# not counted.
#
# Maintainer-only, folded into .gaia/tests/shell-lint.sh.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if [ "$#" -gt 0 ]; then
  if [ "$1" != --root ] || [ "$#" -ne 2 ]; then
    echo "usage: check-readme-shape.sh [--root <dir>]" >&2
    exit 2
  fi
  root="$2"
fi

node - "$root/README.md" <<'JS'
const {readFileSync} = require('node:fs');

const LIMITS = {paragraph: 60, 'list item': 45, 'table cell': 35, section: 250};
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
// The `---|---` row under a table's header, with or without outer pipes.
const DELIMITER_ROW = /^\s*(?=.*\|)\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

const fail = (lines) => {
  console.error(lines.join('\n'));
  console.error('check-readme-shape: split or cut the text, or link to the docs. Never raise a limit.');
  process.exit(1);
};

let source;
try {
  source = readFileSync(process.argv[2], 'utf8');
} catch (error) {
  fail([`README.md:1: cannot be read (${error.code})`]);
}

// Newlines stay, so line numbers stay true.
const blank = (text) => text.replace(/[^\n]/g, '');
// For what is hidden inside a block: a line left empty would end the block, so
// each one keeps a mark that counts as no word.
const mask = (text) => blank(text).replace(/^/gm, '.');
const outsideCode = source
  .replace(/\r\n?/g, '\n')
  // A backtick fence's opening line holds no other backtick; one that does is a
  // code span.
  .replace(/^([ \t]*)(`{3,}(?![^\n]*`)|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[`~]*[ \t]*$/gm, blank)
  .replace(/<!--[\s\S]*?-->/g, blank);

const findings = [];
const withoutInlineCode = outsideCode.replace(/(`+)[^`\n]+\1/g, blank);
withoutInlineCode.split('\n').forEach((text, index) => {
  if (/<\/?(?:table|thead|tbody|tr|td|th)\b/i.test(text)) {
    findings.push(`README.md:${index + 1}: raw HTML table: use a Markdown table, whose cells are counted`);
  }
  if (/<\/?(?:ul|ol|li)\b/i.test(text)) {
    findings.push(`README.md:${index + 1}: raw HTML list: use a Markdown list, whose items are counted`);
  }
});

const prose = outsideCode
  // A tag, unless it sits in inline code, where `<n>` is a placeholder. The
  // space keeps the words on each side of a `<br>` apart.
  .replace(/(`+)[^`\n]+\1|<\/?[A-Za-z][^>]*>/g, (match) => {
    if (match.startsWith('`')) return match;
    return ` ${match.includes('\n') ? mask(match) : ''}`;
  })
  .replace(/!\[[^\]]*\]\([^)]*\)/g, mask)
  .replace(/\]\([^)]*\)/g, (match) => `]${mask(match)}`);

const countWords = (text) => text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

const blocks = [];
let section = {kind: 'section', line: 1, words: 0};
let open;
const close = () => {
  if (open) blocks.push(open);
  open = undefined;
};
const add = (kind, line, text) => {
  const words = countWords(text);
  section.words += words;
  if (kind === 'table cell') blocks.push({kind, line, words});
  else if (open) open.words += words;
  else open = {kind, line, words};
};

const unquote = (text) => text.replace(/^(?:\s*>)+ ?/, '');
const lines = prose.split('\n').map(unquote);
// Indentation is read before tags turn into spaces.
const sourceLines = outsideCode.split('\n').map(unquote);

// A delimiter row makes the line above it the header, and every line below it a
// row until a blank line, a heading or a list item.
const tableRows = new Set();
lines.forEach((text, index) => {
  if (!DELIMITER_ROW.test(text) || !lines[index - 1]?.trim()) return;
  tableRows.add(index - 1).add(index);
  for (let row = index + 1; row < lines.length; row += 1) {
    if (!lines[row].trim() || /^#{1,6} /.test(lines[row]) || LIST_ITEM.test(lines[row])) break;
    tableRows.add(row);
  }
});

const columns = (text) => text.replace(/\t/g, '    ').length;

// A blank line ends a list item only when the next text is indented less than
// the item's own text.
let afterBlank = false;
lines.forEach((text, index) => {
  const line = index + 1;
  if (text.trim() === '') {
    if (open?.kind === 'list item') afterBlank = true;
    else close();
    return;
  }
  if (afterBlank && columns(sourceLines[index].match(/^\s*/)[0]) < open.indent) close();
  afterBlank = false;
  if (/^#{1,6} /.test(text)) {
    close();
    blocks.push(section);
    section = {kind: 'section', line, words: 0};
  } else if (tableRows.has(index) || text.trimStart().startsWith('|')) {
    close();
    for (const cell of text.split(/(?<!\\)\|/)) add('table cell', line, cell);
  } else if (LIST_ITEM.test(text)) {
    close();
    add('list item', line, text.replace(LIST_ITEM, ''));
    open.indent = columns(sourceLines[index].match(LIST_ITEM)?.[0] ?? '');
  } else add('paragraph', line, text);
});
close();
blocks.push(section);

if (blocks.every(({words}) => words === 0)) fail(['README.md:1: holds no words']);

for (const {kind, line, words} of blocks) {
  if (words > LIMITS[kind]) findings.push(`README.md:${line}: ${kind} of ${words} words, limit ${LIMITS[kind]}`);
}
if (findings.length > 0) fail(findings);
console.error('check-readme-shape: clean');
JS
