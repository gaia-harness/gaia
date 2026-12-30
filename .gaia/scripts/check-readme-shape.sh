#!/usr/bin/env bash
# check-readme-shape.sh: fail when the root README.md has a paragraph, list
# item, table cell or section over its word limit, so the page cannot grow dense
# one edit at a time. The limits are the docs site's own.
#
# Usage: check-readme-shape.sh [--root <dir>]   (default: this script's repository)
#
# Exit 0 clean; 1 on a finding, a raw HTML table, or a README.md that is missing
# or holds no words; 2 on a usage error. A host without node fails.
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
const outsideCode = source
  .replace(/\r\n?/g, '\n')
  .replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[`~]*[ \t]*$/gm, blank)
  .replace(/<!--[\s\S]*?-->/g, blank);

const findings = [];
const withoutInlineCode = outsideCode.replace(/(`+)[^`\n]+\1/g, blank);
withoutInlineCode.split('\n').forEach((text, index) => {
  if (/<\/?(?:table|thead|tbody|tr|td|th)\b/i.test(text)) {
    findings.push(`README.md:${index + 1}: raw HTML table: use a Markdown table, whose cells are counted`);
  }
});

const prose = outsideCode
  // A tag, unless it sits in inline code, where `<n>` is a placeholder.
  .replace(/(`+)[^`\n]+\1|<\/?[A-Za-z][^>]*>/g, (match) => (match.startsWith('`') ? match : blank(match)))
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\]\([^)]*\)/g, ']');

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

prose.split('\n').forEach((rawText, index) => {
  const line = index + 1;
  const text = rawText.replace(/^(?:\s*>)+ ?/, '');
  if (text.trim() === '') close();
  else if (/^#{1,6} /.test(text)) {
    close();
    blocks.push(section);
    section = {kind: 'section', line, words: 0};
  } else if (text.trimStart().startsWith('|')) {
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
