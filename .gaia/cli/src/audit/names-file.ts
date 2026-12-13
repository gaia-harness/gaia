/** Whether one file's text names another, by its whole path or by an import that resolves to it. */
import path from 'node:path';

const MODULE_EXTENSIONS: readonly string[] = [
  '.cjs',
  '.js',
  '.jsx',
  '.mjs',
  '.ts',
  '.tsx',
];

// Names many folders share: alone, one of these points at no particular file.
const SHARED_STEMS: readonly string[] = ['CLAUDE', 'index', 'README', 'SKILL'];

// A quoted token with no space in it, so a comment's apostrophe pairs nothing.
const QUOTED = /["'`]([^\s"'`]+)["'`]/g;

const escaped = (text: string): string =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`);

/** Whether `text` holds `word` as a whole name, not inside a longer one. */
export const hasWord = (text: string, word: string): boolean =>
  new RegExp(String.raw`(?<![\w$-])${escaped(word)}(?![\w$-])`).test(text);

/** Whether `text` holds the whole repo-relative path `file`. */
export const hasPath = (text: string, file: string): boolean =>
  new RegExp(
    String.raw`(?<![\w./-])(?:\./)?${escaped(file)}(?![\w/-]|\.\w)`
  ).test(text);

const withoutModuleExtension = (file: string): string => {
  const extension = path.posix.extname(file);

  return MODULE_EXTENSIONS.includes(extension) ?
      file.slice(0, -extension.length)
    : file;
};

// Whether an import specifier written in `importer` resolves to `target`.
const resolvesTo = (
  specifier: string,
  importer: string,
  target: string
): boolean => {
  const stem = withoutModuleExtension(target);
  const spellings = [
    stem,
    ...(path.posix.basename(stem) === 'index' ?
      [path.posix.dirname(stem)]
    : []),
  ];

  if (specifier.startsWith('.')) {
    const joined = path.posix.join(path.posix.dirname(importer), specifier);

    return spellings.includes(
      withoutModuleExtension(joined.replace(/\/$/, ''))
    );
  }

  // `~/x` is the package's `app/x`; `#x` and a bare `test/x` sit under the
  // package root.
  const tail = withoutModuleExtension(
    specifier.replace(/^~\//, 'app/').replace(/^#/, '')
  );

  if (!tail.includes('/')) return false;

  return spellings.some(
    (spelling) =>
      (spelling === tail || spelling.endsWith(`/${tail}`)) &&
      importer.startsWith(spelling.slice(0, -tail.length))
  );
};

/** Whether `text`, the content of `importer`, names the file `target`. */
export const namesFile = (
  text: string,
  importer: string,
  target: string
): boolean => {
  if (hasPath(text, target)) return true;

  const base = path.posix.basename(target);
  const extension = path.posix.extname(base);
  const stem = base.slice(0, base.length - extension.length);
  const isModule = MODULE_EXTENSIONS.includes(extension);
  const isShared = SHARED_STEMS.includes(stem);
  const quoted = [...text.matchAll(QUOTED)].map((match) => match[1] ?? '');

  if (
    isModule &&
    quoted.some((specifier) => resolvesTo(specifier, importer, target))
  ) {
    return true;
  }

  // A prompt is named as the driver reads it, without its extension.
  if (target.startsWith('.gaia/audit/prompts/') && quoted.includes(stem)) {
    return true;
  }

  if (isShared) {
    const parent = path.posix.basename(path.posix.dirname(target));

    return !isModule && hasWord(text, `${parent}/${base}`);
  }

  // Code loads a module by import; anything else names a file by its name.
  return isModule && MODULE_EXTENSIONS.includes(path.posix.extname(importer)) ?
      quoted.includes(base)
    : hasWord(text, base);
};
