#!/usr/bin/env node
// Lists the prose elsewhere in the repo that a change may have made false:
// every Markdown line, code comment and help-text line, outside the change
// itself, that names one of the change's distinctive literals. No model call; the prose check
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
// snake_case and kebab-case names, numbers and number-unit spellings).
//
// A neighbour is a line of a tracked Markdown or text file, the comment part
// of a code line (after `#`, `//`, `/*`, `*` or `<!--`), or a line of help
// text, matched as a whole word (`git grep -w`; macOS `git grep -E` has no
// `\b`). Lines the range adds are not neighbours. Help text is found by name:
// the body of a function or value named for usage or help, a heredoc whose
// delimiter says so, and any line holding `usage:`. A string printed some
// other way is not read.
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
import {literalsOf} from './cleanse/cross-file-blocks.mjs';

// git's well-known empty tree: as the attribute source it holds no
// `.gitattributes`.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const DEFAULT_MAX_DF = 8;
const DEFAULT_MAX_LINES = 300;
// Shorter tokens are mostly ordinary words and short identifiers.
const MINIMUM_LITERAL_LENGTH = 4;
// History ledgers and generated files, never prose a change makes stale.
const EXCLUDED_PATHSPECS = [
  ':!CHANGELOG.md',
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
  // A number with its unit, as spelled: the form `git grep` has to match.
  /(?<![\w.#])\d+(?:\.\d+)?\s?(?:lines?|words?|tokens?|characters?|days?|hours?|h|minutes?|seconds?|ms|s|files?|bytes?|rounds?|attempts?|items?|pages?|steps?|times)\b/g,
  // A bare number of two or more digits; a single digit names nothing.
  /(?<![\w.#])\d{2,}(?!\w|\.\d)/g,
];
// A function, value or heredoc delimiter named for usage or help: the name ends
// there, or in `text`, `message`, `Screen`, `_and_exit` or `_EOF`, so `helpFor`
// and `helper` are not read.
const HELP_NAME =
  '[A-Za-z0-9_]*(?:[Uu]sage|USAGE|[Hh]elp|HELP)(?:_?(?:TEXT|Text|text|MESSAGE|Message|message|Screen|screen)|_and_exit|_EOF)?(?![A-Za-z0-9_])';
// A `usage: Type;` annotation or object member, which is code.
const USAGE_ANNOTATION = /^\s*(?:readonly\s+)?usage\??:\s*[\w.<>[\]| ]+[;,]?\s*$/;
const HELP_FUNCTION = new RegExp(
  `^(\\s*)(?:(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s+${HELP_NAME}\\s*\\(|${HELP_NAME}\\s*\\(\\)\\s*\\{)`
);
const HELP_VALUE = new RegExp(
  `^(\\s*)(?:(?:export|const|let|var|readonly|local)\\s+)*${HELP_NAME}\\s*=\\s*(.*)$`
);
const HELP_HEREDOC = new RegExp(`<<-?\\s*['"]?(${HELP_NAME})['"]?`);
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
  // Unquoted, so a non-ASCII path reads as the file it names.
  const result = spawnSync('git', ['-C', root, '-c', 'core.quotePath=false', ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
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
const changedLines = (root, range) => {
  // The parse below needs git's stock shape, whatever the user's settings say.
  // A tree's `-diff` or `diff=<driver>` attribute would hide or convert lines.
  const diff = git(root, [
    `--attr-source=${EMPTY_TREE}`,
    'diff', '-U0', '--inter-hunk-context=0', '--no-color', '--no-renames', '--no-ext-diff',
    '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', range,
  ]);
  if (diff.status !== 0) fail(3, `git diff ${range} failed: ${diff.stderr.trim()}`);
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
const helpLinesOf = (content) => {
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
 * common literal run past any buffer. Resolves with the exit status and stderr.
 */
const gitLines = (root, args, onLine) =>
  new Promise((resolve) => {
    const child = spawn('git', ['-C', root, '-c', 'core.quotePath=false', ...args]);
    let pending = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) onLine(line);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => resolve({status: null, stderr: error.message}));
    child.on('close', (status) => {
      if (pending !== '') onLine(pending);
      resolve({status, stderr});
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

  const addedAt = new Set(added.map(({file, line}) => `${file}:${line}`));
  const namedIn = matcherFor(literals);
  const helpByFile = new Map();
  const isHelpText = (file, lineNumber) => {
    if (!helpByFile.has(file)) {
      let content = '';
      // A tracked file may be gone from the tree: it then holds no help text.
      // Any other failure would leave the list looking complete when it is not.
      try {
        content = readFileSync(path.join(options.root, file), 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') fail(3, `cannot read ${file}: ${error.message}`);
      }
      helpByFile.set(file, helpLinesOf(content));
    }
    return helpByFile.get(file).has(lineNumber);
  };
  const candidates = [];
  const filesByLiteral = new Map([...literals].map((literal) => [literal, new Set()]));
  const readRow = (row) => {
    const [file, lineNumber, ...rest] = row.split('\0');
    if (rest.length === 0) return;
    const text = rest.join('\0');
    if (addedAt.has(`${file}:${lineNumber}`)) return;
    const comment = proseOf(file, text);
    let named = comment === undefined ? [] : namedIn(comment);
    // Read only when the comment part names nothing, so a file is opened once
    // a code line of it matched.
    if (named.length === 0 && isHelpText(file, Number(lineNumber))) named = namedIn(text);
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
      readRow
    );
  } finally {
    rmSync(folder, {force: true, recursive: true});
  }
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
