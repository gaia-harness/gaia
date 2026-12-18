/** Whether one file's text names another, by its whole path or by an import that resolves to it. */
import path from 'node:path';
import {escapeRegExp} from '../util/escape-regexp.js';

// In the order a constant's module is looked for: most are TypeScript.
const MODULE_EXTENSIONS: readonly string[] = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];

// Names many folders share: alone, one of these points at no particular file.
const SHARED_STEMS: readonly string[] = ['CLAUDE', 'index', 'README', 'SKILL'];

// A quoted token with no space in it, so a comment's apostrophe pairs nothing.
const QUOTED = /["'`]([^\s"'`]+)["'`]/g;

// The non-relative specifiers the packages' path aliases and imports resolve.
const ALIASED = /^(?:~\/|#|test\/)/;

// Where the harness puts packages; one kept elsewhere is not recognized.
const NESTED_PACKAGE = /^(?:apps|packages)\/[^/]+\//;

/** Whether `text` holds `word` as a whole name, not inside a longer one. */
export const hasWord = (text: string, word: string): boolean =>
  new RegExp(String.raw`(?<![\w$-])${escapeRegExp(word)}(?![\w$-])`).test(text);

/** Whether `text` holds the whole repo-relative path `file`. */
export const hasPath = (text: string, file: string): boolean =>
  new RegExp(
    String.raw`(?<![\w./-])(?:\./)?${escapeRegExp(file)}(?![\w/-]|\.\w)`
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
    String.raw`(?<![\w.-])((?:[\w.$\{\}-]+/)*)${escapeRegExp(base)}(?![\w$-])`,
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
    String.raw`(?<![\w-])(?:node|bun|tsx)\s+["']?(?:\./)?${escapeRegExp(target)}(?![\w/-]|\.\w)`
  ).test(text.replaceAll(VARIABLE_ROOT, ''));

// A call that reads the audit prompt its second argument names, by a quoted
// stem or a constant: `readPrompt` in `model.ts`, or `continueFixer` in
// `fix-fixer.ts`, which passes the name on.
const PROMPT_LOADER =
  /\b(?:continueFixer|readPrompt)\(\s*[\w$.]+,\s*(?:["'`]([\w-]+)["'`]|([\w$]+))/g;

const isConstant = (text: string, name: string, value: string): boolean =>
  new RegExp(
    String.raw`\bconst ${escapeRegExp(name)}\s*=\s*["'\`]${escapeRegExp(value)}["'\`]`
  ).test(text);

/** A file's text, undefined when there is none. */
type ReadText = (file: string) => string | undefined;

// Whether `importer` imports `name` from a relative module that declares it as
// a constant holding `value`.
const isImportedConstant = (
  text: string,
  {importer, name, value}: {importer: string; name: string; value: string},
  readText: ReadText
): boolean => {
  const imports = text.matchAll(
    /\bimport\s*\{([^}]*)\}\s*from\s*["'](\.[^"']+)["']/g
  );

  return [...imports].some(([, names = '', specifier = '']) => {
    const declared = names
      .split(',')
      .map((entry) => entry.trim().split(' as '))
      .find((entry) => entry.at(-1) === name)?.[0];

    if (declared === undefined) return false;

    const stem = withoutModuleExtension(
      path.posix.join(path.posix.dirname(importer), specifier)
    );

    for (const extension of MODULE_EXTENSIONS) {
      const module = readText(`${stem}${extension}`);

      if (module !== undefined) return isConstant(module, declared, value);
    }

    return false;
  });
};

const loadsPrompt = (
  text: string,
  importer: string,
  {readText, stem}: {readText: ReadText; stem: string}
): boolean =>
  [...text.matchAll(PROMPT_LOADER)].some(
    ([, quoted, name]) =>
      quoted === stem ||
      (name !== undefined &&
        (isConstant(text, name, stem) ||
          isImportedConstant(text, {importer, name, value: stem}, readText)))
  );

// A `.` or `source` where a shell command starts, up to what it loads.
const SOURCE_COMMAND =
  /(?:^|[!&(;{|]|\b(?:do|else|if|then))[\t ]*(?:\.|source)[\t ]+/gm;

// What each `.` or `source` command loads, through the library's extension: the
// path may hold a command substitution with spaces in it.
const sourcedPaths = (text: string): string[] =>
  [...text.matchAll(SOURCE_COMMAND)].flatMap((match) => {
    const [line = ''] = text
      .slice(match.index + match[0].length)
      .split('\n', 1);
    const end = /\.(?:bash|sh)(?![\w.-])/.exec(line);

    return end === null ? [] : [line.slice(0, end.index + end[0].length)];
  });

// The files a `.` or `source` line is a command in: a hook has no extension.
const SOURCING_EXTENSIONS: readonly string[] = [
  '',
  '.bats',
  ...SHELL_EXTENSIONS,
];

const sourcesLibrary = (
  text: string,
  importer: string,
  target: string
): boolean =>
  SOURCING_EXTENSIONS.includes(path.posix.extname(importer)) &&
  SHELL_EXTENSIONS.includes(path.posix.extname(target)) &&
  sourcedPaths(text).some((sourced) => namesBase(sourced, importer, target));

/**
 * Whether `text`, the content of `importer`, loads `target`: an import that
 * resolves to the module, a library a shell file sources, or an audit prompt
 * whose name it passes to a prompt loader. `readText` finds the value of a
 * name constant the importer imports.
 */
export const loadsFile = (
  text: string,
  {
    importer,
    readText = () => undefined,
  }: {importer: string; readText?: ReadText},
  target: string
): boolean =>
  target.startsWith('.gaia/audit/prompts/') ?
    loadsPrompt(text, importer, {
      readText,
      stem: path.posix.basename(target, path.posix.extname(target)),
    })
  : importedModules(text, importer, [target]).length > 0 ||
    sourcesLibrary(text, importer, target);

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

  if (loadsFile(text, {importer}, target)) return true;

  const base = path.posix.basename(target);
  const isModule = isModulePath(target);

  if (isSharedName(target)) {
    const parent = path.posix.basename(path.posix.dirname(target));

    return !isModule && hasWord(text, `${parent}/${base}`);
  }

  return !isModule && namesBase(text, importer, target);
};
