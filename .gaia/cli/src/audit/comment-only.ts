/**
 * The mechanical proof that a change to a script file touched only its
 * comments, so no check that runs the code can answer differently. A wrong yes
 * skips the typecheck and the tests, so whatever cannot be read, parsed or
 * compared counts as a code change. `isCommentOrClassOnly` also sets plain
 * class names aside, for a change that may merge with no audit.
 */
import type {Node, SourceFile} from 'typescript';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {EXEMPTION_NAME} from '../util/length-exemption.js';
import type {Ts} from '../util/load-typescript.js';
import {loadTypescript} from '../util/load-typescript.js';
import {generatedPaths, isRebuiltBy} from './fix-generated.js';
import {DIRECTIVE} from './prose-only.js';
import type {FlowContext} from './state.js';
import {git, showAt} from './step-helpers.js';

export const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
const JAVASCRIPT_FILE = /\.[cm]?jsx?$/;

// Files a test can read as text.
export const DATA_FOLDER =
  /(?:^|\/)(?:[\w-]*fixtures?(?:__)?|(?:__)?snapshots?(?:__)?|testdata)\//i;

// Data a test can read outside a data folder.
export const DATA_EXTENSION = /\.(?:csv|jsonc?|toml|ya?ml)$/i;
// Not MDX, which compiles to code.
const DOCUMENTATION_FILE = /\.(?:markdown|md)$/i;

export const isDocumentation = (file: string): boolean =>
  DOCUMENTATION_FILE.test(file) && !DATA_FOLDER.test(file);

// In JavaScript a JSDoc tag can state a type, which the typecheck reads.
// Knip and the lint rule against deprecated code read the others in any file.
const isReadByTool = (file: string, comment: string): boolean =>
  DIRECTIVE.test(comment) ||
  comment.includes(EXEMPTION_NAME) ||
  /@(?:alias|beta|deprecated|internal|lintignore|public)\b/.test(comment) ||
  (JAVASCRIPT_FILE.test(file) &&
    comment.startsWith('/**') &&
    comment.includes('@'));

const hasSyntaxError = (source: SourceFile): boolean => {
  const {parseDiagnostics} = source as SourceFile & {
    parseDiagnostics?: readonly unknown[];
  };

  return parseDiagnostics === undefined || parseDiagnostics.length > 0;
};

// The functions whose direct string arguments are class names.
const CLASS_FUNCTIONS = new Set(['clsx', 'cn', 'cva', 'twMerge']);
const CLASS_ATTRIBUTES = new Set(['class', 'className']);

/**
 * The class functions `source` imports under their own name, less each name it
 * also declares: an inner declaration would hide the import, and telling where
 * is not worth a wrong answer.
 */
const importedClassFunctions = (
  ts: Ts,
  source: SourceFile
): ReadonlySet<string> => {
  const imported = new Set<string>();
  const declared = new Set<string>();

  const visit = (node: Node): void => {
    if (ts.isImportSpecifier(node)) {
      if ((node.propertyName ?? node.name).text === node.name.text) {
        imported.add(node.name.text);
      }
    } else if (ts.isImportClause(node)) {
      if (node.name !== undefined) imported.add(node.name.text);
    } else if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionLike(node) ||
        ts.isClassLike(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      declared.add(node.name.text);
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  return new Set(
    [...CLASS_FUNCTIONS].filter(
      (name) => imported.has(name) && !declared.has(name)
    )
  );
};

/**
 * Whether a string literal of `source` is a plain class name: the whole value
 * of a class attribute, or a direct argument of a class function whose result
 * goes to a class attribute, a variable that is not destructured or another
 * class function. One chosen by a condition is not, since the condition then
 * decides what it does.
 */
const classNameTest = (
  ts: Ts,
  source: SourceFile
): ((node: Node) => boolean) => {
  const functions = importedClassFunctions(ts, source);

  const isClassAttribute = (node: Node): boolean =>
    ts.isJsxAttribute(node) &&
    ts.isIdentifier(node.name) &&
    CLASS_ATTRIBUTES.has(node.name.text);

  const isAttributeValue = (node: Node): boolean =>
    isClassAttribute(node.parent) ||
    (ts.isJsxExpression(node.parent) && isClassAttribute(node.parent.parent));

  const isClassCall = (node: Node): boolean =>
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    functions.has(node.expression.text) &&
    // A comparison or any other call could read the class as data.
    (isAttributeValue(node) ||
      (ts.isVariableDeclaration(node.parent) &&
        ts.isIdentifier(node.parent.name)) ||
      isClassCall(node.parent));

  return (node) =>
    ts.isStringLiteral(node) &&
    (isAttributeValue(node) || isClassCall(node.parent));
};

/**
 * What a tool reads in `text`: its syntax tree with the text of each token, and
 * each comment a tool parses with its distance to the code on both sides. With
 * `isClassSetAside`, a plain class name counts as present, whatever it says.
 */
const codeOf = (
  ts: Ts,
  {
    file,
    isClassSetAside,
    text,
  }: {file: string; isClassSetAside: boolean; text: string}
): string | undefined => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  if (hasSyntaxError(source)) return undefined;

  const isClassName =
    isClassSetAside ? classNameTest(ts, source) : (): boolean => false;

  const parts: string[] = [];
  const lineAt = (position: number): number =>
    source.getLineAndCharacterOfPosition(position).line;
  let previousEnd = 0;

  const addToken = (token: Node): void => {
    const start = token.getStart(source);
    const from = token.getFullStart();
    const comments = [
      ...(ts.getTrailingCommentRanges(text, from) ?? []),
      ...(ts.getLeadingCommentRanges(text, from) ?? []),
    ].filter(({end}) => end <= start);

    for (const {end, pos} of comments) {
      const comment = text.slice(pos, end);

      if (isReadByTool(file, comment)) {
        parts.push(
          comment,
          String(lineAt(pos) - lineAt(previousEnd)),
          String(lineAt(start) - lineAt(end))
        );
      }
    }

    if (isClassName(token)) {
      // Only JSX text can read this way, and the kind pushed before it differs.
      parts.push('class name');
    } else {
      // White space at either end of JSX text is part of what it renders.
      parts.push(
        ts.isJsxText(token) ?
          text.slice(from, token.end)
        : token.getText(source)
      );
    }

    previousEnd = token.end;
  };

  // The nesting is kept too: a removed comment that held a line break can make
  // the same tokens parse differently.
  const visit = (node: Node): void => {
    const children = node
      .getChildren(source)
      .filter((child) => !ts.isJSDoc(child));

    parts.push(`(${node.kind}`);
    if (children.length === 0) addToken(node);
    for (const child of children) visit(child);
    parts.push(')');
  };

  const [firstLine = ''] = text.split('\n', 1);

  if (firstLine.startsWith('#!')) parts.push(firstLine);

  visit(source);

  return JSON.stringify(parts);
};

type TextChange = {after: string; before: string; file: string};

const isSameCode = (
  ts: Ts,
  {after, before, file}: TextChange,
  isClassSetAside: boolean
): boolean => {
  if (!SCRIPT_FILE.test(file) || DATA_FOLDER.test(file)) return false;

  // A change the texts do not show is one this comparison cannot judge.
  if (before === after) return false;

  const code = codeOf(ts, {file, isClassSetAside, text: before});

  return (
    code !== undefined &&
    code === codeOf(ts, {file, isClassSetAside, text: after})
  );
};

/** Whether the two texts of a script file differ in their comments alone, none of them one a tool reads. */
export const isCommentOnly = (ts: Ts, change: TextChange): boolean =>
  isSameCode(ts, change, false);

/** `isCommentOnly`, where a changed plain class name is no code either. */
export const isCommentOrClassOnly = (ts: Ts, change: TextChange): boolean =>
  isSameCode(ts, change, true);

/**
 * `code` less each generated bundle whose changed sources among `paths` are all
 * proven comment-only: a bundle keeps some comments, and no proof can read it.
 * One in `remoded`, added, deleted or given another mode, stays.
 */
const withoutCommentOnlyBundles = (
  context: FlowContext,
  paths: readonly string[],
  {code, remoded}: {code: readonly string[]; remoded: ReadonlySet<string>}
): string[] => {
  const rebuilt = code.filter((bundle) => {
    if (remoded.has(bundle)) return false;

    const sources = paths.filter((source) => isRebuiltBy(bundle, [source]));

    return (
      sources.length > 0 &&
      sources.every(
        (source) => !isDocumentation(source) && !code.includes(source)
      )
    );
  });
  // Unreadable attributes keep every bundle.
  const bundles = generatedPaths(context, rebuilt) ?? [];

  return code.filter((file) => !bundles.includes(file));
};

/**
 * The paths among `paths` that are neither documentation, a script proven to
 * differ only in comments since the commit `since` (in the working tree, or up
 * to the commit `until`), nor a bundle rebuilt from such scripts alone. An added
 * or deleted file, or one with another mode, always counts.
 */
export const selectCodeChanges = (
  context: FlowContext,
  paths: readonly string[],
  {since, until}: {since: string; until?: string}
): string[] => {
  const selected = paths.filter((file) => !isDocumentation(file));

  if (selected.length === 0) return [];

  // It gives each file's modes, which the texts do not show.
  const raw = git(
    context,
    ...gitZArgs('diff', [
      '--raw',
      '--no-renames',
      since,
      ...(until === undefined ? [] : [until]),
      '--',
      ...selected,
    ])
  );
  // The driver's own compiler, never one the audited tree names.
  const ts = loadTypescript(path.dirname(fileURLToPath(import.meta.url)));

  if (ts === undefined || raw.exitCode !== 0) return selected;

  // Each entry is `:<mode before> <mode after> ...`, then its path. An added or
  // deleted file has a zero mode on one side.
  const entries = splitZStream(raw.stdout);
  const remoded = new Set(
    entries.filter((_path, index) => {
      const [before, after] = (entries[index - 1] ?? '').slice(1).split(' ');

      return index % 2 === 1 && before !== after;
    })
  );

  const code = selected.filter((file) => {
    if (remoded.has(file)) return true;

    const before = showAt(context, since, file);
    const after =
      until === undefined ?
        context.effects.readFile(path.join(context.root, file))
      : showAt(context, until, file);

    return (
      before === undefined ||
      after === undefined ||
      !isCommentOnly(ts, {after, before, file})
    );
  });

  return withoutCommentOnlyBundles(context, paths, {code, remoded});
};
