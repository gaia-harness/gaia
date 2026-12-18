/**
 * Whether one file's text names or loads another: by its path, an import that
 * resolves to it, sourcing it, or passing its name to a prompt loader.
 */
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

// What a module imports beside modules.
const IMPORTED_EXTENSIONS = [...MODULE_EXTENSIONS, '.css', '.json'];

// Names many folders share: alone, one of these points at no particular file.
const SHARED_STEMS: readonly string[] = ['CLAUDE', 'index', 'README', 'SKILL'];

// A quoted token with no space in it, so a comment's apostrophe pairs nothing.
// A bundler query (`./app.css?url`) says how to load the file, not which.
const QUOTED = /["'`]([^\s"'`?]+)(?:\?[^\s"'`]*)?["'`]/g;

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

const specifiersIn = (text: string): string[] =>
  [...text.matchAll(QUOTED)].map((match) => match[1] ?? '');

/** The modules among `files` that a quoted specifier in `importer`'s `text` resolves to. */
export const importedModules = (
  text: string,
  importer: string,
  files: readonly string[]
): string[] => {
  const specifiers = specifiersIn(text);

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
  /\b(?:continueFixer|readPrompt)\(\s*(?:[\w$.]+|\{(?:[^{}]|\{[^{}]*\})*\}),\s*(?:["'`]([\w-]+)["'`]|([\w$]+))/g;

const isConstant = (text: string, name: string, value: string): boolean =>
  new RegExp(
    String.raw`\bconst ${escapeRegExp(name)}\s*(?::[^=;]+)?=\s*["'\`]${escapeRegExp(value)}["'\`]`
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

// The files a `.` or `source` line is a command in: a hook has no extension.
const SOURCING_EXTENSIONS = ['', '.bats', ...SHELL_EXTENSIONS];

// Each matches a comment (captured), or a literal that may hold a comment's
// opener, so reading left to right starts no comment inside one. Not matched, so
// an opener in one reads as a comment: a quoted shell string that spans lines, a
// template nested in another, a regex after a `)`.
const MODULE_TOKEN =
  /(\/\/.*|\/\*[\s\S]*?\*\/)|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|(?:[!&(,:;=>?[{|}]|\breturn)\s*\/(?![*/])(?:\\.|\[(?:\\.|[^\\\]\n])*\]|[^/[\\\n])+\//g;

const SHELL_TOKEN = /(?<![^\s&();|])(#.*)|\\.|'[^'\n]*'|"(?:\\.|[^"\\\n])*"/g;

// `text` with each comment `token` captures blanked, so a commented-out import
// or prompt load is none.
const withoutComments = (text: string, token: RegExp): string =>
  text.replaceAll(token, (match: string, comment?: string) =>
    comment === undefined ? match : ' '
  );

const isAuditPrompt = (file: string): boolean =>
  file.startsWith('.gaia/audit/prompts/');

// Whether `importer` loads the audit prompt `target`: a module or shell file
// whose code holds the prompt's quoted path, or a module that passes its name to
// a prompt loader.
const loadsPrompt = (
  text: string,
  {importer, readText}: {importer: string; readText: ReadText},
  target: string
): boolean => {
  const isModule = isModulePath(importer);

  if (
    !isModule &&
    (PATH_LIST.test(importer) ||
      !SOURCING_EXTENSIONS.includes(path.posix.extname(importer)))
  ) {
    return false;
  }

  const code = withoutComments(text, isModule ? MODULE_TOKEN : SHELL_TOKEN);
  const stem = path.posix.basename(target, path.posix.extname(target));
  const quotedPath = new RegExp(String.raw`(["'\`])${escapeRegExp(target)}\1`);

  return (
    quotedPath.test(code) ||
    (isModule ? [...code.matchAll(PROMPT_LOADER)] : []).some(
      ([, quoted, name]) =>
        quoted === stem ||
        (name !== undefined &&
          (isConstant(code, name, stem) ||
            isImportedConstant(code, {importer, name, value: stem}, readText)))
    )
  );
};

// A line whose first command is `.` or `source`, and what follows on it.
const SOURCE_LINE = /^[\t ]*(?:\.|source)[\t ]+(\S.*)$/gm;

// An innermost `$(...)` or `${...}`: `${BASH_SOURCE[0]%/*}` says as little
// about the folder as `$directory` does.
const EXPANSION = /\$\([^()]*\)|\$\{[^{}]*\}/g;

// A `${name:-text}`, `-`, `:=` or `=` default that ends the path, so its text
// names the file. One followed by `/` is only a folder, which may be any folder.
const DEFAULTED = /\$\{\w+(?:\[[^\]]*\])?:?[-=]([^{}]*)\}(?!["']?\/)/g;

// The first shell word: the path a source line loads. What follows it on the
// line, a later command or a comment, is not sourced.
const FIRST_WORD = /^(?:"[^"]*"|'[^']*'|[^\s"&'();<>|])+/;

const sourcedPath = (loaded: string): string => {
  let rest = loaded;
  let previous;

  do {
    previous = rest;
    rest = rest.replaceAll(DEFAULTED, '$1').replaceAll(EXPANSION, '$$root');
  } while (rest !== previous);

  return (FIRST_WORD.exec(rest)?.[0] ?? '').replaceAll(/["']/g, '');
};

const sourcesLibrary = (
  text: string,
  importer: string,
  target: string
): boolean =>
  SOURCING_EXTENSIONS.includes(path.posix.extname(importer)) &&
  SHELL_EXTENSIONS.includes(path.posix.extname(target)) &&
  [...text.matchAll(SOURCE_LINE)].some(([, loaded = '']) => {
    const sourced = sourcedPath(loaded);

    return (
      sourced === path.posix.basename(target) ||
      namesBase(sourced, importer, target)
    );
  });

/**
 * Whether `text`, the content of `importer`, loads `target`: an import that
 * resolves to it, a library a shell file sources, or an audit prompt
 * whose quoted path it holds or whose name it passes to a prompt loader.
 * `readText` finds the value of a name constant the importer imports.
 */
export const loadsFile = (
  text: string,
  {
    importer,
    readText = () => undefined,
  }: {importer: string; readText?: ReadText},
  target: string
): boolean =>
  isAuditPrompt(target) ?
    loadsPrompt(text, {importer, readText}, target)
  : (isModulePath(importer) &&
      IMPORTED_EXTENSIONS.includes(path.posix.extname(target)) &&
      specifiersIn(withoutComments(text, MODULE_TOKEN)).some((specifier) =>
        resolvesTo(specifier, importer, target)
      )) ||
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

  // A non-module's quoted relative path imports nothing, yet still calls.
  if (
    importedModules(text, importer, [target]).length > 0 ||
    loadsFile(text, {importer}, target)
  ) {
    return true;
  }

  const base = path.posix.basename(target);
  const isModule = isModulePath(target);

  if (isSharedName(target)) {
    const parent = path.posix.basename(path.posix.dirname(target));

    return !isModule && hasWord(text, `${parent}/${base}`);
  }

  return !isModule && namesBase(text, importer, target);
};

/**
 * Whether the file `importer`, whose content is `text`, is a direct caller of
 * `target`: it names the file, or loads the audit prompt through a constant
 * `readText` finds.
 */
export const callsFile = (
  text: string,
  source: {importer: string; readText: ReadText},
  target: string
): boolean =>
  namesFile(text, source.importer, target) ||
  (isAuditPrompt(target) && loadsPrompt(text, source, target));
