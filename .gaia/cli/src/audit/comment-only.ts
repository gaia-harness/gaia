/**
 * The mechanical proof that a change to a script file touched only its
 * comments, so no check that runs the code can answer differently. A wrong yes
 * skips the typecheck and the tests, so whatever cannot be read, parsed or
 * compared counts as a code change.
 */
import type {Node, SourceFile} from 'typescript';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Ts} from '../util/load-typescript.js';
import {loadTypescript} from '../util/load-typescript.js';
import {generatedPaths, isRebuiltBy} from './fix-generated.js';
import {DIRECTIVE} from './prose-only.js';
import type {FlowContext} from './state.js';
import {git, showAt} from './step-helpers.js';

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
const JAVASCRIPT_FILE = /\.[cm]?jsx?$/;

// Files a test can read as text.
export const DATA_FOLDER =
  /(?:^|\/)(?:[\w-]*fixtures?(?:__)?|(?:__)?snapshots?(?:__)?|testdata)\//i;
// Not MDX, which compiles to code.
const DOCUMENTATION_FILE = /\.(?:markdown|md)$/i;

const isDocumentation = (file: string): boolean =>
  DOCUMENTATION_FILE.test(file) && !DATA_FOLDER.test(file);

// In JavaScript a JSDoc tag can state a type, which the typecheck reads.
// Knip reads the others in any file.
const isReadByTool = (file: string, comment: string): boolean =>
  DIRECTIVE.test(comment) ||
  /@(?:alias|beta|internal|lintignore|public)\b/.test(comment) ||
  (JAVASCRIPT_FILE.test(file) &&
    comment.startsWith('/**') &&
    comment.includes('@'));

const hasSyntaxError = (source: SourceFile): boolean => {
  const {parseDiagnostics} = source as SourceFile & {
    parseDiagnostics?: readonly unknown[];
  };

  return parseDiagnostics === undefined || parseDiagnostics.length > 0;
};

/**
 * What a tool reads in `text`: its syntax tree with the text of each token, and
 * each comment a tool parses with its distance to the code on both sides.
 */
const codeOf = (ts: Ts, file: string, text: string): string | undefined => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  if (hasSyntaxError(source)) return undefined;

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

    // White space at either end of JSX text is part of what it renders.
    parts.push(
      ts.isJsxText(token) ? text.slice(from, token.end) : token.getText(source)
    );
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

/** Whether the two texts of a script file differ in their comments alone, none of them one a tool reads. */
export const isCommentOnly = (
  ts: Ts,
  {after, before, file}: {after: string; before: string; file: string}
): boolean => {
  if (!SCRIPT_FILE.test(file) || DATA_FOLDER.test(file)) return false;

  // A change the texts do not show is one this comparison cannot judge.
  if (before === after) return false;

  const code = codeOf(ts, file, before);

  return code !== undefined && code === codeOf(ts, file, after);
};

/**
 * `code` less each generated bundle whose changed sources among `paths` are all
 * proven comment-only: a bundle keeps some comments, and no proof can read it.
 */
const withoutCommentOnlyBundles = (
  context: FlowContext,
  paths: readonly string[],
  code: readonly string[]
): string[] => {
  const rebuilt = code.filter((bundle) => {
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
 * to the commit `until`), nor a bundle rebuilt from such scripts alone.
 */
export const selectCodeChanges = (
  context: FlowContext,
  paths: readonly string[],
  {since, until}: {since: string; until?: string}
): string[] => {
  const selected = paths.filter((file) => !isDocumentation(file));

  if (selected.length === 0) return [];

  // It names a changed file mode, which the texts do not show.
  const summary = git(
    context,
    'diff',
    '--summary',
    '--no-renames',
    since,
    ...(until === undefined ? [] : [until]),
    '--',
    ...selected
  );
  // The driver's own compiler, never one the audited tree names.
  const ts = loadTypescript(path.dirname(fileURLToPath(import.meta.url)));

  if (ts === undefined || summary.exitCode !== 0 || summary.stdout !== '') {
    return selected;
  }

  const code = selected.filter((file) => {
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

  return withoutCommentOnlyBundles(context, paths, code);
};
