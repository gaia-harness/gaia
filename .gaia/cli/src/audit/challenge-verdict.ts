/** Reads the verdict line out of a challenger's or a dispute's reply. */

// A verdict line may carry list or emphasis markup around its text.
const LEADING_MARKUP = new Set([' ', '\t', '*', '-', '>', '`']);
const TRAILING_MARKUP = new Set([' ', '\t', '\r', '*', '`']);

// A path-like token, absolute or `~/` allowed. Not preceded by a word or path
// character, so the `/host.com:443` tail of `https://host.com:443` cannot
// match as an absolute path; a colon may precede it (`see:src/a.ts:12`).
const PATH_LIKE = String.raw`(?<![\w./@-])(?:~?\/)?[\w@.-]+(?:\/[\w@.-]+)*`;
const FILE_LINE = new RegExp(String.raw`${PATH_LIKE}:\d+`, 'g');
const PATH_TOKEN = new RegExp(PATH_LIKE, 'g');

// A bare `name.tld:port` has the same shape as `file.ext:line`, so without a
// directory only a known source extension, a known dotfile or a known extensionless
// file counts: an allowlist, because top-level domains cannot be listed.
const SOURCE_EXTENSIONS = new Set([
  'astro',
  'awk',
  'bash',
  'bats',
  'c',
  'cfg',
  'cjs',
  'clj',
  'conf',
  'cpp',
  'cs',
  'css',
  'cts',
  'dart',
  'ex',
  'exs',
  'go',
  'gradle',
  'graphql',
  'h',
  'hpp',
  'hs',
  'html',
  'ini',
  'java',
  'jq',
  'js',
  'json',
  'jsonc',
  'jsx',
  'kt',
  'kts',
  'less',
  'lock',
  'lua',
  'md',
  'mdx',
  'mjs',
  'mts',
  'php',
  'pl',
  'prisma',
  'properties',
  'proto',
  'py',
  'rb',
  'rs',
  'rst',
  'sass',
  'scala',
  'scss',
  'sed',
  'sh',
  'snap',
  'sql',
  'svelte',
  'swift',
  'tf',
  'tmpl',
  'toml',
  'ts',
  'tsx',
  'txt',
  'vue',
  'xml',
  'yaml',
  'yml',
  'zsh',
]);

const EXTENSIONLESS_FILES = new Set([
  'changelog',
  'codeowners',
  'dockerfile',
  'gemfile',
  'justfile',
  'license',
  'makefile',
  'procfile',
  'rakefile',
  'readme',
]);

// A dotfile with no further dot has no extension to check, so `.internal:443` in
// `*.internal:443` would pass as one; only a known name counts.
const KNOWN_DOTFILES = new Set([
  'babelrc',
  'bashrc',
  'dockerignore',
  'editorconfig',
  'env',
  'eslintignore',
  'eslintrc',
  'gitattributes',
  'gitignore',
  'gitmodules',
  'mailmap',
  'npmignore',
  'npmrc',
  'nvmrc',
  'prettierignore',
  'prettierrc',
  'zshrc',
]);

const VERSION_LIKE = /^v?\d+(?:\.\d+)*$/;

const isSourceFile = (token: string): boolean => {
  const target = token.slice(0, token.lastIndexOf(':'));
  const basename = target.split('/').pop() ?? '';
  const [stem = ''] = basename.toLowerCase().split('.');
  const extension = basename.includes('.') ? basename.split('.').pop() : '';

  if (!/\w/.test(basename) || VERSION_LIKE.test(basename)) return false;
  // A path with a directory is a citation whatever its extension: `bin/gaia`,
  // `.husky/pre-commit`.
  if (target.includes('/')) return true;

  if (basename.startsWith('.')) {
    const rest = basename.replace(/^\.+/, '').toLowerCase();

    // `.env.example`: a known dotfile name followed by a variant suffix.
    return rest.includes('.') ?
        SOURCE_EXTENSIONS.has((extension ?? '').toLowerCase()) ||
          KNOWN_DOTFILES.has(rest.split('.', 1)[0] ?? '')
      : KNOWN_DOTFILES.has(rest);
  }
  if (EXTENSIONLESS_FILES.has(stem)) return true;

  return SOURCE_EXTENSIONS.has((extension ?? '').toLowerCase());
};

/** Every `file:line` that `text` cites, in the order written. */
export const citedFileLines = (text: string): {file: string; line: number}[] =>
  [...text.matchAll(FILE_LINE)]
    .filter(([token]) => isSourceFile(token))
    .map(([token]) => {
      const colon = token.lastIndexOf(':');

      return {
        file: token.slice(0, colon),
        line: Number(token.slice(colon + 1)),
      };
    });

const withoutClosingDots = (token: string): string => {
  let end = token.length;

  while (end > 0 && token.charAt(end - 1) === '.') end -= 1;

  return token.slice(0, end);
};

/**
 * Every path with a `/` that `text` names, with or without a `:line`, less a
 * sentence's closing dot.
 */
export const namedPaths = (text: string): string[] =>
  [...text.matchAll(PATH_TOKEN)]
    .map(([token]) => withoutClosingDots(token))
    .filter((token) => token.includes('/'));

/** Whether `text` cites a `file:line`, the evidence a refute must carry where it decides a merge. */
export const citesFileLine = (text: string): boolean =>
  citedFileLines(text).length > 0;

const stripMarkup = (text: string): string => {
  let start = 0;
  let end = text.length;

  while (start < end && LEADING_MARKUP.has(text.charAt(start))) start += 1;
  while (end > start && TRAILING_MARKUP.has(text.charAt(end - 1))) end -= 1;

  const stripped = text.slice(start, end);
  const trailing = text.slice(end).trimEnd();
  const closer = trailing.indexOf('`');

  // A keyword written as code (`REFUTED`:) closes its own backtick right after
  // the word, which is not a span of the detail.
  const keywordCloser =
    text.slice(0, start).includes('`') && /^[\w-]+`/.test(stripped) ? 1 : 0;
  const detailBackticks = (stripped.match(/`/g) ?? []).length - keywordCloser;

  // A reply ending in a code span keeps the backtick that closes it, and
  // nothing after it: only a backtick that closed nothing was markup around
  // the whole line.
  return detailBackticks % 2 === 1 && closer !== -1 ?
      `${stripped}${trailing.slice(0, closer + 1)}`
    : stripped;
};

// A reply that echoes the option list before answering carries lines like
// `REFUTED: <evidence>`; the placeholder is not a verdict.
const PLACEHOLDER_DETAIL = /^<[^<>]*>$/;

const isPlaceholder = (keyword: string, line: string): boolean =>
  PLACEHOLDER_DETAIL.test(
    line
      .slice(keyword.length)
      .replace(/^\s*:?\s*/, '')
      .trim()
  );

// The end of a sentence, then the markup that opens what follows. `e.g.` and
// `i.e.` end none: what follows them is a mention.
const AFTER_SENTENCE = /(?<!\b(?:e\.g|i\.e))[.!?]["'”’)]*\s*([*`]*)/g;

type Verdict<Keyword extends string> = {keyword: Keyword; line: string};

// What a keyword that opens its line must be followed by; anything else makes it
// the first word of a sentence about the verdict.
// A code span counts only after a space: without one, the backtick closes a
// keyword written as code.
const AFTER_OPENING_KEYWORD =
  /^[*`]*(?:\s+`|\s*(?:$|[:,;(–—]|-+(?=\s|$)|\.+(?=[\s*`]|$)))/;

// A downgrade names its tier before the separator.
const DOWNGRADE_TIER =
  /^[*`]*\s+(?:to\s+)?[*`(]*(?:critical|major|minor)\b[*`]*\)?/i;

// A conflict may name its two requirements with no separator before them.
const CONFLICT_SIDES = /^[*`]*\s+(?=between\s+[*`]*[A-Z]+\d)/;

const LEAD_INS = new Map([
  ['DOWNGRADE', DOWNGRADE_TIER],
  ['REQUIREMENT-CONFLICT', CONFLICT_SIDES],
]);

// What follows `keyword` on its line, past the tier a downgrade names. A
// conflict's lead-in to its two sides reads as a separator.
const afterKeyword = (keyword: string, line: string): string => {
  const rest = line.slice(keyword.length);
  const leadIn = LEAD_INS.get(keyword);

  return leadIn === undefined ? rest : (
      rest.replace(leadIn, keyword === 'DOWNGRADE' ? '' : ',')
    );
};

const isOpeningVerdict = (keyword: string, line: string): boolean =>
  line.startsWith(keyword) &&
  AFTER_OPENING_KEYWORD.test(afterKeyword(keyword, line));

// Verdicts written straight after a sentence, with no line break. Unlike one
// that opens its line, such a keyword needs its colon to be more than a mention.
const inlineVerdicts = <Keyword extends string>(
  reply: string,
  keywords: readonly Keyword[]
): Verdict<Keyword>[] =>
  reply.split('\n').flatMap((whole) =>
    [...whole.matchAll(AFTER_SENTENCE)].flatMap((match) => {
      const [matched, markup = ''] = match;
      const line = stripMarkup(
        whole.slice(match.index + matched.length - markup.length)
      );
      const keyword = keywords.find(
        (candidate) =>
          line.startsWith(candidate) &&
          /^[*`]*:/.test(afterKeyword(candidate, line))
      );

      return keyword === undefined || isPlaceholder(keyword, line) ?
          []
        : [{keyword, line}];
    })
  );

/**
 * The first line of `reply` that opens with a keyword followed by a separator or
 * by nothing, and that keyword. With none, the verdict that follows a sentence on
 * its line; two that disagree are no verdict.
 */
export const findVerdict = <Keyword extends string>(
  reply: string,
  keywords: readonly Keyword[]
): undefined | Verdict<Keyword> => {
  for (const line of reply.split('\n').map(stripMarkup)) {
    const keyword = keywords.find((candidate) =>
      isOpeningVerdict(candidate, line)
    );

    if (keyword !== undefined && !isPlaceholder(keyword, line)) {
      return {keyword, line};
    }
  }

  const inline = inlineVerdicts(reply, keywords);
  const [first] = inline;

  return inline.every(({keyword}) => keyword === first?.keyword) ? first : (
      undefined
    );
};

/**
 * The text after a verdict line's keyword and the separator that follows it;
 * empty when the line says nothing more. The result reaches the PR, so the
 * keyword itself never does.
 */
export const verdictDetail = (keyword: string, line: string): string =>
  // Only a separator right after the keyword goes: a later colon belongs to
  // a `file:line` the reply cites. A backtick goes only when it closes a
  // keyword written as code (`REFUTED`:), so with no space before it, never
  // when it opens a cited span. A dot or hyphen separates only when a space
  // follows, since a cited path or flag can start with one.
  line
    .slice(keyword.length)
    .replace(/^\**(?:`+(?=[\s*:–—,;]|[-.]+(?:\s|$)|$))?/, '')
    .replace(/^[\s*]*(?:[:–—,;]|[-.]+(?=\s|$))?\s*/, '')
    .trim();
