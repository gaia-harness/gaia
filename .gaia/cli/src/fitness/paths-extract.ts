import {bodyLines, stripInlineCode} from './markdown.js';

export type ImportReference = {
  line: number;
  token: string;
};

export type PathReference = {
  line: number;
  /** True when the token came from a markdown link, which also resolves against the file's folder. */
  linked: boolean;
  token: string;
};

/**
 * Extensions a slash-free backticked token must carry to count as a file. A
 * bare `console.log` or `v1.2` is code or prose, and flagging it as a dead
 * file would drown the real findings.
 */
const BARE_FILE_EXTENSIONS = new Set([
  'bats',
  'cjs',
  'css',
  'html',
  'js',
  'json',
  'jsonc',
  'jsonl',
  'md',
  'mdx',
  'mjs',
  'sh',
  'toml',
  'ts',
  'tsx',
  'txt',
  'yaml',
  'yml',
]);

export const PATH_CHARACTERS = /^[\w./@+-]+$/;

export const LINE_SUFFIX = /:\d+(?:-\d+)?$/;

export const EXTENSION = /\.([A-Z0-9]+)$/i;

// A host name leading the token (`site.com/docs`) is a web address, and a
// leading `@` is an npm scope: neither names a file in the project. The top
// level domains are listed because `foo.sh/bar` could still be a folder.
const WEB_ADDRESS =
  /^[\da-z-]+(?:\.[\da-z-]+)*\.(?:ai|app|co|com|dev|edu|gov|io|net|org)\//i;
const ELLIPSIS_SEGMENT = /(?:^|\/)\.{3,}(?:\/|$)/;

/** Normalizes a candidate token; undefined when it is not a repo-relative path. */
export const asRepositoryPath = (candidate: string): string | undefined => {
  const token = (candidate.split('#', 1)[0] ?? '').replace(LINE_SUFFIX, '');

  if (
    token === '' ||
    token.startsWith('/') ||
    token.startsWith('-') ||
    token.startsWith('@')
  ) {
    return undefined;
  }

  if (!PATH_CHARACTERS.test(token)) return undefined;

  if (WEB_ADDRESS.test(token) || ELLIPSIS_SEGMENT.test(token)) {
    return undefined;
  }

  // `.md` names an extension, not a file; a dotfile such as `.eslintrc.json`
  // carries a second segment.
  if (
    /^\.[A-Z0-9]+$/i.test(token) &&
    BARE_FILE_EXTENSIONS.has(token.slice(1))
  ) {
    return undefined;
  }

  if (token.includes('/')) return token;

  const extension = EXTENSION.exec(token)?.[1];

  return extension !== undefined && BARE_FILE_EXTENSIONS.has(extension) ?
      token
    : undefined;
};

export const BACKTICKED = /`([^`\n]+)`/g;
const LINK_TARGET = /\]\(([^)\s]+)\)/g;
const SCHEME = /^[A-Z][A-Z0-9+.-]*:/i;

/** Backticked and markdown-linked repo-relative paths in `text`, outside fenced code. */
export const extractPathReferences = (text: string): PathReference[] => {
  const references: PathReference[] = [];

  for (const [index, line] of bodyLines(text).entries()) {
    for (const match of line.matchAll(BACKTICKED)) {
      const token = asRepositoryPath(match[1] ?? '');

      if (token !== undefined) {
        references.push({line: index + 1, linked: false, token});
      }
    }

    for (const match of stripInlineCode(line).matchAll(LINK_TARGET)) {
      const target = match[1] ?? '';
      const token = SCHEME.test(target) ? undefined : asRepositoryPath(target);

      if (token !== undefined) {
        references.push({line: index + 1, linked: true, token});
      }
    }
  }

  return references;
};

const IMPORT = /(?:^|\s)@(\S+)/g;
const TRAILING_PUNCTUATION = new Set([')', ',', '.', ':', ';']);

const trimTrailingPunctuation = (value: string): string => {
  let end = value.length;

  while (end > 0 && TRAILING_PUNCTUATION.has(value.charAt(end - 1))) end -= 1;

  return value.slice(0, end);
};

/**
 * `@path` imports in `text`: an `@` at the start of a line or after
 * whitespace, outside code. A bare `@mention` with no `/` or `.` is not a file.
 */
export const extractImports = (text: string): ImportReference[] => {
  const imports: ImportReference[] = [];

  for (const [index, line] of bodyLines(text).entries()) {
    for (const match of stripInlineCode(line).matchAll(IMPORT)) {
      const token = trimTrailingPunctuation(match[1] ?? '');

      if (token.includes('/') || token.includes('.')) {
        imports.push({line: index + 1, token});
      }
    }
  }

  return imports;
};
