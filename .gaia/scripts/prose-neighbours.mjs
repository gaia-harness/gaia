#!/usr/bin/env node
// Lists the prose elsewhere in the repo that a change may have made false:
// every Markdown line and code comment, outside the change itself, that names
// one of the change's distinctive literals. No model call; the prose check
// and the author read the list against the consistency criterion.
//
// Usage:
//   node .gaia/scripts/prose-neighbours.mjs --root <tree> --range <rev-range>
//        [--max-df <n>] [--max-lines <n>]
//   --range      what `git diff` compares, e.g. `<base>...HEAD` or `<a>..<b>`
//   --max-df     most files a literal may appear in and still count
//                (default 8): a literal common across the repo names nothing
//   --max-lines  most neighbour lines printed (default 300); past it the
//                output says `truncated`
//
// Literals come from the added AND the removed lines, since a removed name
// leaves every line still naming it stale: Markdown lines through the
// cross-file cleanse parser (`literalsOf` in cleanse/cross-file-blocks.mjs),
// and every line through the token patterns below (paths, flags, camelCase,
// snake_case and kebab-case names).
//
// A neighbour is a line of a tracked Markdown or text file, or the comment
// part of a code line (after `#`, `//`, `/*`, `*` or `<!--`), matched as a
// whole word (`git grep -w`; macOS `git grep -E` has no `\b`). Lines the
// range adds are not neighbours. Help text inside string literals is not
// read: a stale usage string is the review's to find.
//
// stdout (exit 0), one JSON object:
//   {"schema": 1, "range": "...", "max_df": n, "truncated": bool,
//    "literals": [{"text", "df", "counted"}],
//    "neighbours": [{"file", "line", "text", "literals": [...]}]}
// Exit codes: 0 ok (no neighbours is ok); 2 usage error; 3 a git command
// failed (one `prose-neighbours: <reason>` line on stderr, nothing on stdout).

import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {literalsOf} from './cleanse/cross-file-blocks.mjs';

const DEFAULT_MAX_DF = 8;
const DEFAULT_MAX_LINES = 300;
// Shorter tokens are mostly ordinary words and short identifiers.
const MINIMUM_LITERAL_LENGTH = 4;
// History ledgers and generated files, never prose a change makes stale.
const EXCLUDED_PATHSPECS = [
  ':!CHANGELOG.md',
  ':!wiki/log.md',
  ':!wiki/meta/**',
  // Both CLI bundles; the glob avoids naming the maintainer one, which no
  // adopter tree has.
  ':(exclude,glob).gaia/cli/gaia*',
  ':!**/*.snap',
  ':!**/*.json',
  ':!**/*.jsonl',
  ':!pnpm-lock.yaml',
];
const PROSE_FILE = /\.(md|mdx|txt)$/;
const TOKEN_PATTERNS = [
  // Repo paths with an extension.
  /(?:[\w.@-]+\/)+[\w.@-]+\.[A-Za-z]{1,5}\b/g,
  // Long flags.
  /(?<![\w-])--[a-z][a-z0-9-]{2,}/g,
  // camelCase names.
  /\b[a-z]+[A-Z][A-Za-z0-9]*\b/g,
  // snake_case and SCREAMING_CASE names.
  /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g,
  // kebab-case names of three or more parts: script and command names.
  /\b[a-z][a-z0-9]*(?:-[a-z0-9]+){2,}\b/g,
];
const COMMENT_START = /^\s*(?:#(?!!)|\/\/|\/\*|\*|<!--)/;
const TRAILING_COMMENT = /\s(?:\/\/|#)\s(.*)$/;

const fail = (code, message) => {
  process.stderr.write(`prose-neighbours: ${message}\n`);
  process.exit(code);
};

const parseArguments = (argv) => {
  const options = {maxDf: DEFAULT_MAX_DF, maxLines: DEFAULT_MAX_LINES, range: '', root: ''};
  const positive = (flag, value) => {
    if (!/^[1-9]\d*$/.test(value ?? '')) fail(2, `${flag} needs a positive integer`);
    return Number(value);
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    index += 1;
    if (flag === '--root') options.root = value ?? '';
    else if (flag === '--range') options.range = value ?? '';
    else if (flag === '--max-df') options.maxDf = positive(flag, value);
    else if (flag === '--max-lines') options.maxLines = positive(flag, value);
    else fail(2, `unknown argument ${flag}`);
  }
  if (options.root === '' || options.range === '') fail(2, '--root and --range are required');
  return options;
};

const git = (root, args) => {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  return result;
};

/** The range's changed lines: added lines with their new line numbers, removed lines' text. */
const changedLines = (root, range) => {
  const diff = git(root, ['diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', range]);
  if (diff.status !== 0) fail(3, `git diff ${range} failed: ${diff.stderr.trim()}`);
  const added = [];
  const removed = [];
  let file = '';
  let oldFile = '';
  let newLine = 0;
  for (const line of diff.stdout.split('\n')) {
    if (line.startsWith('--- ')) {
      oldFile = line.startsWith('--- a/') ? line.slice(6) : '';
    } else if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice(6) : '';
    } else if (line.startsWith('@@')) {
      newLine = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    } else if (line.startsWith('+') && file !== '') {
      added.push({file, line: newLine, text: line.slice(1)});
      newLine += 1;
    } else if (line.startsWith('-') && oldFile !== '') {
      removed.push({file: oldFile, text: line.slice(1)});
    }
  }
  return {added, removed};
};

const literalsOfLine = ({file, text}) => {
  const found = new Set();
  if (PROSE_FILE.test(file)) for (const literal of literalsOf([text])) found.add(literal);
  for (const pattern of TOKEN_PATTERNS) {
    for (const match of text.matchAll(pattern)) found.add(match[0]);
  }
  return [...found].filter(
    (literal) => literal.length >= MINIMUM_LITERAL_LENGTH && !literal.includes('\n')
  );
};

/** The part of a matched line that is prose: all of it in a prose file, else its comment. */
const proseOf = (file, text) => {
  if (PROSE_FILE.test(file)) return text;
  if (COMMENT_START.test(text)) return text;
  return TRAILING_COMMENT.exec(text)?.[1];
};

const main = () => {
  const options = parseArguments(process.argv.slice(2));
  const {added, removed} = changedLines(options.root, options.range);
  const literals = new Set();
  for (const line of [...added, ...removed]) {
    for (const literal of literalsOfLine(line)) literals.add(literal);
  }
  const output = {
    literals: [],
    max_df: options.maxDf,
    neighbours: [],
    range: options.range,
    schema: 1,
    truncated: false,
  };
  if (literals.size === 0) {
    process.stdout.write(`${JSON.stringify(output)}\n`);
    return;
  }

  const folder = mkdtempSync(path.join(tmpdir(), 'prose-neighbours-'));
  const patternFile = path.join(folder, 'patterns');
  let grep;
  try {
    writeFileSync(patternFile, `${[...literals].join('\n')}\n`);
    grep = git(options.root, [
      'grep', '-n', '-I', '-F', '-w', '--no-color', '-f', patternFile,
      '--', '.', ...EXCLUDED_PATHSPECS,
    ]);
  } finally {
    rmSync(folder, {force: true, recursive: true});
  }
  // Exit 1 is no match.
  if (grep.status !== 0 && grep.status !== 1) fail(3, `git grep failed: ${grep.stderr.trim()}`);

  const addedAt = new Set(added.map(({file, line}) => `${file}:${line}`));
  const wordAt = (text, literal) => {
    let from = text.indexOf(literal);
    while (from !== -1) {
      const before = text[from - 1] ?? ' ';
      const after = text[from + literal.length] ?? ' ';
      if (!/\w/.test(before) && !/\w/.test(after)) return true;
      from = text.indexOf(literal, from + 1);
    }
    return false;
  };
  const candidates = [];
  const filesByLiteral = new Map([...literals].map((literal) => [literal, new Set()]));
  for (const row of grep.stdout.split('\n')) {
    const match = /^(.+?):(\d+):(.*)$/.exec(row);
    if (match === null) continue;
    const [, file, lineNumber, text] = match;
    if (addedAt.has(`${file}:${lineNumber}`)) continue;
    const prose = proseOf(file, text);
    if (prose === undefined) continue;
    const named = [...literals].filter((literal) => wordAt(prose, literal));
    if (named.length === 0) continue;
    for (const literal of named) filesByLiteral.get(literal).add(file);
    candidates.push({file, line: Number(lineNumber), literals: named, text: text.trim()});
  }

  const counted = new Set(
    [...filesByLiteral].filter(([, files]) => files.size <= options.maxDf).map(([literal]) => literal)
  );
  output.literals = [...filesByLiteral]
    .map(([text, files]) => ({counted: counted.has(text), df: files.size, text}))
    .filter(({df}) => df > 0)
    .toSorted((first, second) => first.text.localeCompare(second.text));
  const neighbours = candidates
    .map((candidate) => ({...candidate, literals: candidate.literals.filter((literal) => counted.has(literal))}))
    .filter((candidate) => candidate.literals.length > 0)
    .toSorted((first, second) => first.file.localeCompare(second.file) || first.line - second.line);
  output.truncated = neighbours.length > options.maxLines;
  output.neighbours = neighbours.slice(0, options.maxLines);
  process.stdout.write(`${JSON.stringify(output)}\n`);
};

main();
