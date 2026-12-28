/** Reads the verdict line out of a challenger's or a dispute's reply. */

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

type Verdict<Keyword extends string> = {keyword: Keyword; line: string};

// A capitalized word, the tier only `DOWNGRADE` takes, and the colon. Markup
// may stand around each.
const VERDICT =
  /(?<![\w-])([A-Z]+(?:-[A-Z]+)*)((?<=DOWNGRADE)[*`]*\s[*`]*(?:[Cc]ritical|[Mm]ajor|[Mm]inor))?[*`]*:/g;

// A reply that echoes the option list before answering carries lines like
// `REFUTED: <evidence>`; the placeholder is not a verdict.
const PLACEHOLDER = /^\s*<[^<>]*>[\s*`]*(?::|$)/;

/** What a verdict line says after its colon. The result reaches the PR, so the keyword itself never does. */
export const verdictDetail = (line: string): string =>
  line
    .slice(line.indexOf(':') + 1)
    // The markup that closes a keyword written with its colon inside it.
    .replace(/^[*`]+(?=\s)/, '')
    .trim();

// Drops the markup that ends a verdict line, but not a backtick that closes a
// code span of its detail.
const withoutClosingMarkup = (line: string): string => {
  let end = line.length;

  while (end > 0 && TRAILING_MARKUP.has(line.charAt(end - 1))) end -= 1;

  const stripped = line.slice(0, end);
  const closer = line.indexOf('`', end);
  const backticks = verdictDetail(stripped).split('`').length - 1;

  return backticks % 2 === 1 && closer !== -1 ?
      line.slice(0, closer + 1)
    : stripped;
};

/**
 * The verdict of `reply`: a keyword, for `DOWNGRADE` with its tier, followed by a
 * colon, wherever it stands, with the rest of its line. Different keywords are
 * no verdict, as none at all is: the finding then stays as it was.
 */
export const findVerdict = <Keyword extends string>(
  reply: string,
  keywords: readonly Keyword[]
): undefined | Verdict<Keyword> => {
  const verdicts = reply.split('\n').flatMap((line) =>
    [...line.matchAll(VERDICT)].flatMap((match) => {
      const [matched, word, tier] = match;
      const keyword = keywords.find((candidate) => candidate === word);
      const isRead =
        keyword !== undefined &&
        (word !== 'DOWNGRADE' || tier !== undefined) &&
        !PLACEHOLDER.test(line.slice(match.index + matched.length));

      return isRead ?
          [{keyword, line: withoutClosingMarkup(line.slice(match.index))}]
        : [];
    })
  );
  const [first] = verdicts;

  return verdicts.every(({keyword}) => keyword === first?.keyword) ? first : (
      undefined
    );
};
