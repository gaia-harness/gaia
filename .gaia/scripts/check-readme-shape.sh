#!/usr/bin/env bash
# check-readme-shape.sh: fail when the root README.md has a paragraph, list
# item, table cell or section over its word limit, so the page cannot grow dense
# one edit at a time. The limits are the docs site's own.
#
# Usage: check-readme-shape.sh [--root <dir>]   (default: this script's repository)
#
# Exit 0 clean; 1 on a finding, or a README.md that is missing or holds no
# words; 2 on a usage error. A host without node fails.
#
# It counts plain Markdown and refuses, outside code and HTML comments, the
# forms it does not measure: a tab, a raw HTML tag other than an <img> alone on
# its line, an indented line, a link or image that wraps, and a table row with
# no leading pipe. Misreading any other form is a known limit.
#
# Headings, images, link targets, HTML comments and fenced code are not counted.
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
const HEADING = /^#{1,6} /;
const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s+/;
const DELIMITER_ROW = /^(?=.*\|)(?=.*-)[\s|:-]+$/;
// A fence, a comment or inline code, whichever opens first. A line of three
// backticks that holds another backtick is inline code.
const HIDDEN = /^(`{3,}(?![^\n]*`)|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[`~]*[ \t]*$|^<!--[\s\S]*?--> *|<!--[\s\S]*?-->|(`+)[^`\n]+\2/gm;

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
const hide = (inlineCode) =>
  source
    .replace(/\r\n?/g, '\n')
    .replace(HIDDEN, (match, fence, ticks) => (ticks ? inlineCode(match) : match.replace(/[^\n]/g, '')))
    .split('\n')
    .map((text) => text.replace(/^(?:> ?)+/, ''));

const findings = [];
const refuse = (index, message) => findings.push(`README.md:${index + 1}: ${message}`);

// Complete pairs go first, innermost outward, so a "]" inside a link's text
// cannot pass for the end of that text.
const unclosed = (text) => {
  const rest = text.replace(/!?\[[^[\]]*\](?:\([^)]*\)|(?!\())/g, '');
  return rest === text ? text : unclosed(rest);
};

const plain = hide(() => '`');
let inTable = false;
plain.forEach((text, index) => {
  if (text.trim() === '' || HEADING.test(text) || LIST_ITEM.test(text)) inTable = false;
  else if (text.startsWith('|') || DELIMITER_ROW.test(text)) inTable = true;
  if (text.includes('\t')) refuse(index, 'tab: use spaces');
  if (/^\s+\S/.test(text)) refuse(index, 'indented line: start it at the margin, with no nested list, paragraph or fence');
  if (/\[[^\]]*$|\]\([^)]*$/.test(unclosed(text))) refuse(index, 'wrapped link or image: keep it on one line');
  if (text.trim() !== '' && !text.startsWith('|') && (inTable || [text, plain[index + 1] ?? ''].some((row) => DELIMITER_ROW.test(row)))) {
    refuse(index, 'table row with no leading pipe: start it with `|`, or leave a blank line after the table');
  }
});
const page = plain.join('\n');
for (const {0: tag, index} of page.matchAll(/<\/?[A-Za-z][\w-]*(?:\s[^>]*)?\/?>/g)) {
  const line = page.slice(0, index).split('\n').length - 1;
  if (!/^<img\s/i.test(tag) || plain[line].trim() !== tag) refuse(line, 'raw HTML tag: use plain Markdown');
}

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

hide((code) => code).forEach((shown, index) => {
  const line = index + 1;
  // The dot counts as no word and keeps the line from ending its paragraph.
  const text = shown.replace(/^<img\s.*>\s*$|!\[[^\]]*\]\([^)]*\)/gi, '.').replace(/\]\([^)]*\)/g, ']');
  if (text.trim() === '') close();
  else if (HEADING.test(text)) {
    close();
    blocks.push(section);
    section = {kind: 'section', line, words: 0};
  } else if (text.startsWith('|')) {
    close();
    for (const cell of text.split(/(?<!\\)\|/)) add('table cell', line, cell);
  } else if (LIST_ITEM.test(text)) {
    close();
    add('list item', line, text.replace(LIST_ITEM, ''));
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
