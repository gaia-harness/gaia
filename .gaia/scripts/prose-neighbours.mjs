#!/usr/bin/env node
// Lists the prose elsewhere in the repo that a change may have made false:
// every Markdown line, code comment and help-text line, outside the change
// itself, that names one of the change's distinctive literals. No model call; the prose check
// and the author read the list against the consistency criterion.
//
// Usage:
//   node .gaia/scripts/prose-neighbours.mjs --root <tree> --range <rev-range>
//        [--max-df <n>] [--max-lines <n>] [--timeout-seconds <n>]
//   --range      what `git diff` compares, e.g. `<base>...HEAD` or `<a>..<b>`
//   --max-df     most files a literal may appear in and still count
//                (default 8): a literal common across the repo names nothing
//   --max-lines  most neighbour lines printed (default 300); past it the
//                output says `truncated`
//   --timeout-seconds  one deadline for the git calls together, counted from
//                the start: a call still running at it is killed and the script
//                fails (default 100, under the audit's own bound; at most 3600)
//
// Literals come from the added AND the removed lines, since a removed name
// leaves every line still naming it stale: Markdown lines through the
// cross-file cleanse parser (`literalsOf` in cleanse/cross-file-blocks.mjs),
// and every line through the token patterns below (paths with or without an
// extension, flags, PascalCase, camelCase, snake_case and two-or-more-part
// kebab-case names, numbers and number-unit spellings).
//
// A neighbour is a line of a tracked Markdown or text file, the comment part
// of a code line (after `#`, `//`, `/*`, `*` or `<!--`), or a line of help
// text, matched as a whole word (`git grep -w`; macOS `git grep -E` has no
// `\b`). Lines the range adds are not neighbours, and of CHANGELOG.md only the
// `## [Unreleased]` section is searched. `helpLinesOf` in
// cleanse/cross-file-blocks.mjs says which lines are help text.
//
// stdout (exit 0), one JSON object:
//   {"schema": 1, "range": "...", "max_df": n, "truncated": bool,
//    "literals": [{"text", "df", "counted"}],
//    "neighbours": [{"file", "line", "text", "literals": [...]}]}
// Exit codes: 0 ok (no neighbours is ok); 2 usage error; 3 a git command or a
// file read failed (one `prose-neighbours: <reason>` line on stderr, nothing on
// stdout).

import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {helpLinesOf, literalsOf} from './cleanse/cross-file-blocks.mjs';

// git's well-known empty tree: as the attribute source it holds no
// `.gitattributes`.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const DEFAULT_MAX_DF = 8;
const DEFAULT_MAX_LINES = 300;
// Under the audit driver's own bound, so a hung git is reported by this script.
const DEFAULT_TIMEOUT_SECONDS = 100;
// Past about 2147483 seconds Node's timer overflows and fires at once.
const MAXIMUM_TIMEOUT_SECONDS = 3600;
// A failing git can write without end; its first lines name the failure.
const MAXIMUM_STDERR_LENGTH = 64 * 1024;
// Shorter tokens are mostly ordinary words and short identifiers.
const MINIMUM_LITERAL_LENGTH = 4;
// A change log's released sections are history; its Unreleased one describes
// current behavior, so only that section is searched.
const CHANGELOG_FILE = 'CHANGELOG.md';
const UNRELEASED_HEADING = /^## \[Unreleased\]/i;
// History ledgers and generated files, never prose a change makes stale.
const EXCLUDED_PATHSPECS = [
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
  // Repo paths without one: under a dot folder, or two or more folders deep.
  // A lone `and/or` is neither.
  /(?<![\w./-])(?:\.[\w@-]+\/[\w.@/-]*[\w@/-]|(?:[\w@-][\w.@-]*\/){2,}(?:[\w.@-]*[\w@-])?)/g,
  // PascalCase names of two or more words: classes, components, types.
  /\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b/g,
  // Long flags.
  /(?<![\w-])--[a-z][a-z0-9-]{2,}/g,
  // camelCase names.
  /\b[a-z]+[A-Z][A-Za-z0-9]*\b/g,
  // snake_case and SCREAMING_CASE names.
  /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g,
  // kebab-case names: script and command names.
  /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g,
  // A number with its unit, as spelled: the form `git grep` has to match.
  /(?<![\w.#])\d+(?:\.\d+)?\s?(?:lines?|words?|tokens?|characters?|days?|hours?|h|minutes?|seconds?|ms|s|files?|bytes?|rounds?|attempts?|items?|pages?|steps?|times)\b/g,
  // A bare number of two or more digits; a single digit names nothing.
  /(?<![\w.#])\d{2,}(?!\w|\.\d)/g,
];
const COMMENT_START = /^\s*(?:#(?!!)|\/\/|\/\*|\*|<!--)/;
const TRAILING_COMMENT = /\s(?:\/\/|#)\s(.*)$/;

const fail = (code, message) => {
  process.stderr.write(`prose-neighbours: ${message}\n`);
  process.exit(code);
};

const parseArguments = (argv) => {
  const options = {
    maxDf: DEFAULT_MAX_DF,
    maxLines: DEFAULT_MAX_LINES,
    range: '',
    root: '',
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
  };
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
    else if (flag === '--timeout-seconds') options.timeoutSeconds = positive(flag, value);
    else fail(2, `unknown argument ${flag}`);
  }
  if (options.root === '' || options.range === '') fail(2, '--root and --range are required');
  if (options.timeoutSeconds > MAXIMUM_TIMEOUT_SECONDS) {
    fail(2, `--timeout-seconds is at most ${MAXIMUM_TIMEOUT_SECONDS}`);
  }
  return options;
};

// A zero timeout means none to Node, so a passed deadline still gets 1 ms.
const millisecondsUntil = (deadline) => Math.max(1, deadline - Date.now());

const git = (root, args, deadline) => {
  // Unquoted, so a non-ASCII path reads as the file it names.
  const result = spawnSync('git', ['-C', root, '-c', 'core.quotePath=false', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: millisecondsUntil(deadline),
  });
  return result;
};

const C_ESCAPES = {a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v'};

/** The path a C-quoted header names, its surrounding quotes already dropped. */
const unquote = (quoted) =>
  quoted.replace(/\\([0-7]{3}|.)/g, (_match, escape) =>
    escape.length === 3 ?
      String.fromCharCode(Number.parseInt(escape, 8))
    : (C_ESCAPES[escape] ?? escape)
  );

/** The range's changed lines: added lines with their new line numbers, removed lines' text. */
const changedLines = (root, range, deadline) => {
  // The parse below needs git's stock shape, whatever the user's settings say.
  // A tree's `-diff` or `diff=<driver>` attribute would hide or convert lines.
  const diff = git(
    root,
    [
      `--attr-source=${EMPTY_TREE}`,
      'diff', '-U0', '--inter-hunk-context=0', '--no-color', '--no-renames', '--no-ext-diff',
      '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', range,
    ],
    deadline
  );
  if (diff.status !== 0) {
    fail(3, `git diff ${range} failed: ${diff.error?.message ?? diff.stderr.trim()}`);
  }
  const added = [];
  const removed = [];
  let file = '';
  let oldFile = '';
  let newLine = 0;
  // `---` and `+++` name files only in a header: a changed line may start so.
  let isHeader = false;
  // git ends a header path holding a space with a tab, and C-quotes one holding
  // a quote, a backslash or a control character.
  const headerPath = (line, side) => {
    const spelled = line.slice(4).replace(/\t$/, '');
    const name =
      spelled.startsWith('"') && spelled.endsWith('"') ? unquote(spelled.slice(1, -1)) : spelled;
    return name.startsWith(side) ? name.slice(side.length) : '';
  };
  for (const line of diff.stdout.split('\n')) {
    if (line.startsWith('diff --git ')) {
      isHeader = true;
    } else if (isHeader && line.startsWith('--- ')) {
      oldFile = headerPath(line, 'a/');
    } else if (isHeader && line.startsWith('+++ ')) {
      file = headerPath(line, 'b/');
    } else if (line.startsWith('@@')) {
      isHeader = false;
      newLine = Number(/\+(\d+)/.exec(line)?.[1] ?? 0);
    } else if (!isHeader && line.startsWith('+') && file !== '') {
      added.push({file, line: newLine, text: line.slice(1)});
      newLine += 1;
    } else if (!isHeader && line.startsWith('-') && oldFile !== '') {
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
  // A number is short and still names a bound the prose may repeat.
  return [...found].filter(
    (literal) =>
      (literal.length >= MINIMUM_LITERAL_LENGTH || /^\d/.test(literal)) &&
      !literal.includes('\n')
  );
};

/**
 * Which `literals` a line names as whole words, in their given order. Each is
 * looked up by its first word, so a line costs its own words rather than one
 * search per literal: a common number matches rows by the hundred thousand.
 */
const matcherFor = (literals) => {
  const byWord = new Map();
  const wordless = [];
  [...literals].forEach((literal, order) => {
    const first = /\w+/.exec(literal);
    if (first === null) {
      wordless.push({literal, offset: 0, order});
      return;
    }
    const entry = {literal, offset: first.index, order};
    if (byWord.has(first[0])) byWord.get(first[0]).push(entry);
    else byWord.set(first[0], [entry]);
  });
  const isWholeAt = (text, literal, start) =>
    start >= 0 &&
    text.startsWith(literal, start) &&
    !/\w/.test(text[start - 1] ?? ' ') &&
    !/\w/.test(text[start + literal.length] ?? ' ');

  return (text) => {
    const found = new Map();
    for (const word of text.matchAll(/\w+/g)) {
      for (const {literal, offset, order} of byWord.get(word[0]) ?? []) {
        if (isWholeAt(text, literal, word.index - offset)) found.set(order, literal);
      }
    }
    for (const {literal, order} of wordless) {
      let from = text.indexOf(literal);
      while (from !== -1 && !isWholeAt(text, literal, from)) from = text.indexOf(literal, from + 1);
      if (from !== -1) found.set(order, literal);
    }
    return [...found].toSorted(([first], [second]) => first - second).map(([, literal]) => literal);
  };
};

/**
 * Hands each line of `git`'s output to `onLine` as it arrives: the matches of a
 * common literal run past any buffer. `onLine` returns false to stop and kill
 * git, as `deadline` does. Resolves with the exit status, null when
 * killed, and the start of stderr.
 */
const gitLines = (root, args, deadline, onLine) =>
  new Promise((resolve) => {
    const child = spawn('git', ['-C', root, '-c', 'core.quotePath=false', ...args], {
      timeout: millisecondsUntil(deadline),
    });
    // A line's chunks are joined once, at its end: re-copying the partial line
    // on every chunk is quadratic in its length.
    let pending = [];
    let stderr = '';
    let isStopped = false;
    const hand = (line) => {
      if (isStopped || onLine(line) !== false) return;
      isStopped = true;
      child.kill();
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      let from = 0;
      for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', from)) {
        pending.push(chunk.slice(from, end));
        hand(pending.join(''));
        pending = [];
        from = end + 1;
      }
      if (from < chunk.length) pending.push(chunk.slice(from));
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(0, MAXIMUM_STDERR_LENGTH);
    });
    child.on('error', (error) => resolve({status: null, stderr: error.message}));
    child.on('close', (status, signal) => {
      if (pending.length > 0) hand(pending.join(''));
      resolve({
        status,
        stderr: signal === null ? stderr : `killed by ${signal}; ${stderr}`,
      });
    });
  });

/** The part of a matched line that is prose: all of it in a prose file, else its comment. */
const proseOf = (file, text) => {
  if (PROSE_FILE.test(file)) return text;
  if (COMMENT_START.test(text)) return text;
  return TRAILING_COMMENT.exec(text)?.[1];
};

const main = async () => {
  const options = parseArguments(process.argv.slice(2));
  const deadline = Date.now() + options.timeoutSeconds * 1000;
  const {added, removed} = changedLines(options.root, options.range, deadline);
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

  const addedAt = new Set(added.map(({file, line}) => `${file}:${line}`));
  const namedIn = matcherFor(literals);
  const helpByFile = new Map();
  // Recorded, not failed on, inside the stream: exiting there would leave git
  // running and the pattern folder behind.
  let readFailure;
  const isHelpText = (file, lineNumber) => {
    if (!helpByFile.has(file)) {
      let content = '';
      // A tracked file may be gone from the tree: it then holds no help text.
      // Any other failure would leave the list looking complete when it is not.
      try {
        content = readFileSync(path.join(options.root, file), 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') readFailure = `cannot read ${file}: ${error.message}`;
      }
      helpByFile.set(file, helpLinesOf(content));
    }
    return helpByFile.get(file).has(lineNumber);
  };
  let unreleased;
  // The 1-based lines under the Unreleased heading, up to the next release.
  const isReleasedHistory = (lineNumber) => {
    if (unreleased === undefined) {
      let lines = [];
      try {
        lines = readFileSync(path.join(options.root, CHANGELOG_FILE), 'utf8').split('\n');
      } catch (error) {
        if (error.code !== 'ENOENT') readFailure = `cannot read ${CHANGELOG_FILE}: ${error.message}`;
      }
      const start = lines.findIndex((line) => UNRELEASED_HEADING.test(line));
      const next = lines.findIndex((line, index) => index > start && line.startsWith('## '));
      unreleased =
        start === -1 ? {from: 0, to: 0} : {from: start + 1, to: next === -1 ? lines.length : next};
    }
    return lineNumber <= unreleased.from || lineNumber > unreleased.to;
  };
  const candidates = [];
  const filesByLiteral = new Map([...literals].map((literal) => [literal, new Set()]));
  const readRow = (row) => {
    const [file, lineNumber, ...rest] = row.split('\0');
    if (rest.length === 0) return;
    const text = rest.join('\0');
    if (addedAt.has(`${file}:${lineNumber}`)) return;
    if (file === CHANGELOG_FILE && isReleasedHistory(Number(lineNumber))) return;
    const comment = proseOf(file, text);
    let named = comment === undefined ? [] : namedIn(comment);
    // Read only when the comment part names nothing, so a file is opened once
    // a code line of it matched.
    if (named.length === 0 && isHelpText(file, Number(lineNumber))) named = namedIn(text);
    if (readFailure !== undefined) return false;
    for (const literal of named) filesByLiteral.get(literal).add(file);
    // A literal past --max-df stays past it, so a row naming only those is dropped now.
    if (!named.some((literal) => filesByLiteral.get(literal).size <= options.maxDf)) return;
    candidates.push({file, line: Number(lineNumber), literals: named, text: text.trim()});
  };

  const folder = mkdtempSync(path.join(tmpdir(), 'prose-neighbours-'));
  const patternFile = path.join(folder, 'patterns');
  let grep;
  try {
    writeFileSync(patternFile, `${[...literals].join('\n')}\n`);
    grep = await gitLines(
      options.root,
      [
        // -z, so a path git would C-quote arrives as the file it names.
        // --no-column: `grep.column` would add a field to each row.
        'grep', '-z', '-n', '--no-column', '-I', '-F', '-w', '--no-color', '-f', patternFile,
        '--', '.', ...EXCLUDED_PATHSPECS,
      ],
      deadline,
      readRow
    );
  } finally {
    rmSync(folder, {force: true, recursive: true});
  }
  if (readFailure !== undefined) fail(3, readFailure);
  // Exit 1 is no match.
  if (grep.status !== 0 && grep.status !== 1) fail(3, `git grep failed: ${grep.stderr.trim()}`);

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

await main();
