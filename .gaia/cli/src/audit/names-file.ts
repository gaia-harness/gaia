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

// The non-relative specifiers the packages' path aliases and imports resolve.
const ALIASED = /^(?:~\/|#|test\/)/;

// Where the harness puts packages; one kept elsewhere is not recognized.
const NESTED_PACKAGE = /^(?:apps|packages)\/[^/]+\//;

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

  // Any other quoted path that merely ends like a module imports nothing.
  if (!ALIASED.test(specifier)) return false;

  // `~/x` is the package's `app/x`; `#x` and a bare `test/x` sit under the
  // package root.
  const tail = withoutModuleExtension(
    specifier.replace(/^~\//, 'app/').replace(/^#/, '')
  );

  if (!tail.includes('/')) return false;

  return spellings.some((spelling) => {
    if (spelling !== tail && !spelling.endsWith(`/${tail}`)) return false;

    const root = spelling.slice(0, -tail.length);

    // An alias resolves within its own package, so one in a nested package
    // never reaches a file at the repository root.
    return root === '' ?
        !NESTED_PACKAGE.test(importer)
      : importer.startsWith(root);
  });
};

/** Whether `file` is code another module imports. */
const isModulePath = (file: string): boolean =>
  MODULE_EXTENSIONS.includes(path.posix.extname(file));

/** The modules among `files` that a quoted specifier in `importer`'s `text` resolves to. */
export const importedModules = (
  text: string,
  importer: string,
  files: readonly string[]
): string[] => {
  const specifiers = [...text.matchAll(QUOTED)].map((match) => match[1] ?? '');

  return files.filter(
    (file) =>
      isModulePath(file) &&
      specifiers.some((specifier) => resolvesTo(specifier, importer, file))
  );
};

/** Whether `file`'s basename alone points at no particular file. */
export const isSharedName = (file: string): boolean =>
  SHARED_STEMS.includes(path.posix.basename(file, path.posix.extname(file)));

// A shell root such as `$ROOT/` before a path says nothing about which file.
const VARIABLE_ROOT = /\$\{?\w+\}?\//g;

// A script sourced or run from a variable folder may sit in any folder.
const SHELL_EXTENSIONS: readonly string[] = ['.bash', '.sh'];

// Whether `text`, in `importer`, spells the basename of `target` as a path
// (`./base`, `"$dir/base"`) that reaches it: `x/notes.md` does not name
// `y/notes.md`, and a bare `package.json` names no particular file. A path
// with no folder of its own resolves from the importer's folder.
const namesBase = (text: string, importer: string, target: string): boolean => {
  const base = path.posix.basename(target);
  const mention = new RegExp(
    String.raw`(?<![\w.-])((?:[\w.$\{\}-]+/)*)${escaped(base)}(?![\w$-])`,
    'g'
  );

  return [...text.matchAll(mention)].some((match) => {
    const prefix = match[1] ?? '';

    // `"$dir"/base` leaves only the slash before the name.
    if (prefix === '' && text[match.index - 1] !== '/') return false;

    const segments = prefix.split('/');
    const folders = segments.filter(
      (folder) => !['', '.', '..'].includes(folder) && !folder.includes('$')
    );

    if (folders.length > 0) {
      return `/${path.posix.dirname(target)}`.endsWith(`/${folders.join('/')}`);
    }

    const isVariableRooted =
      text[match.index - 1] === '/' || prefix.includes('$');

    if (
      isVariableRooted &&
      SHELL_EXTENSIONS.includes(path.posix.extname(target))
    ) {
      return true;
    }

    const steps = segments.filter((segment) => !segment.includes('$'));

    return (
      path.posix.join(path.posix.dirname(importer), ...steps, base) === target
    );
  });
};

// A list of paths (a `.tsv` table, an ignore or exclude list, CODEOWNERS)
// names files without calling them, so a fix could drop an entry unasked.
const PATH_LIST = /(?:\.tsv|ignore|-exclude|CODEOWNERS)$/;

// Whether Markdown `text` holds a command that runs the module `target`, as
// agent and skill instructions do.
const runsModule = (text: string, target: string): boolean =>
  new RegExp(
    String.raw`(?<![\w-])(?:node|bun|tsx)\s+["']?(?:\./)?${escaped(target)}(?![\w/-]|\.\w)`
  ).test(text.replaceAll(VARIABLE_ROOT, ''));

/**
 * Whether `text`, the content of `importer`, loads `target`: an import that
 * resolves to the module, or the audit prompt it reads, which the driver names
 * by its stem without the extension.
 */
export const loadsFile = (
  text: string,
  importer: string,
  target: string
): boolean => {
  if (target.startsWith('.gaia/audit/prompts/')) {
    const stem = path.posix.basename(target, path.posix.extname(target));

    return [...text.matchAll(QUOTED)].some((match) => match[1] === stem);
  }

  return importedModules(text, importer, [target]).length > 0;
};

/**
 * Whether `text`, the content of `importer`, names the file `target`. A module
 * is named only by its path or an import that resolves to it, never by its
 * basename, which unrelated files share. Markdown calls a module only by
 * running it, so a page that just cites one never names it.
 */
export const namesFile = (
  text: string,
  importer: string,
  target: string
): boolean => {
  if (PATH_LIST.test(importer)) return false;

  if (isModulePath(target) && path.posix.extname(importer) === '.md') {
    return runsModule(text, target);
  }

  if (hasPath(text.replaceAll(VARIABLE_ROOT, ''), target)) return true;

  if (loadsFile(text, importer, target)) return true;

  const base = path.posix.basename(target);
  const isModule = isModulePath(target);

  if (isSharedName(target)) {
    const parent = path.posix.basename(path.posix.dirname(target));

    return !isModule && hasWord(text, `${parent}/${base}`);
  }

  return !isModule && namesBase(text, importer, target);
};
