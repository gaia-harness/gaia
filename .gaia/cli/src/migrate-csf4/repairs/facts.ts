/**
 * What the codemod loses, read from the CSF3 original before it runs: the
 * opening comment, the meta's custom args type, and the factory-built exports
 * it skips. Also which story exports of the converted file are built by a call
 * Storybook's indexer does not read as a story.
 */
import type {
  CallExpression,
  Expression,
  SourceFile,
  TypeNode,
} from 'typescript';
import {boundNames} from '../../util/typescript-nodes.js';
import {
  exportedDeclarations,
  factoryCallOf,
  findDeclaration,
  findExportDefault,
  findMetaBinding,
  findPreviewImport,
  parseSource,
  topLevelFunctions,
  unwrapExpression,
} from './ast.js';
import type {Ts} from './ast.js';
import {extractLeadingComment} from './leading-comment.js';

/** Facts about a CSF3 original that its codemod output no longer carries. */
export type PreCodemodFacts = {
  factoryExports: readonly string[];
  leadingComment: string | undefined;
  metaArgsType: string | undefined;
};

/** The X of a `Meta<X>` type, unless X is `typeof <Component>`. */
const customArgsType = (
  ts: Ts,
  type: TypeNode | undefined
): string | undefined => {
  if (!type || !ts.isTypeReferenceNode(type)) return undefined;
  const name =
    ts.isIdentifier(type.typeName) ?
      type.typeName.text
    : type.typeName.right.text;

  if (name !== 'Meta') return undefined;
  const [argument] = type.typeArguments ?? [];

  if (!argument || ts.isTypeQueryNode(argument)) return undefined;

  return argument.getText();
};

const argsTypeOfExpression = (
  ts: Ts,
  expression: Expression
): string | undefined => {
  let current = expression;

  while (
    ts.isParenthesizedExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isAsExpression(current)
  ) {
    if (!ts.isParenthesizedExpression(current)) {
      const found = customArgsType(ts, current.type);

      if (found) return found;
    }
    current = current.expression;
  }

  return undefined;
};

const metaArgsTypeOf = (ts: Ts, file: SourceFile): string | undefined => {
  const exportDefault = findExportDefault(ts, file);

  if (!exportDefault) return undefined;
  const {expression} = exportDefault;

  if (!ts.isIdentifier(expression)) return argsTypeOfExpression(ts, expression);
  const meta = findDeclaration(ts, file, expression.text)?.declaration;

  if (!meta) return undefined;

  return (
    customArgsType(ts, meta.type) ??
    (meta.initializer ? argsTypeOfExpression(ts, meta.initializer) : undefined)
  );
};

/** Reads the facts the codemod would lose from a CSF3 original. */
export const capturePreCodemodFacts = (
  ts: Ts,
  source: string,
  filePath: string
): PreCodemodFacts => {
  const file = parseSource(ts, source, filePath);
  const functions = topLevelFunctions(ts, file);

  return {
    factoryExports: exportedDeclarations(ts, file)
      .filter(({declaration}) =>
        factoryCallOf(ts, declaration.initializer, functions)
      )
      .map(({name}) => name),
    leadingComment: extractLeadingComment(source)?.comment,
    metaArgsType: metaArgsTypeOf(ts, file),
  };
};

/**
 * Each export of `file` by a variable statement or an export list, under its
 * exported name, with its local initializer. Functions, classes, `export
 * default` statements and re-exports from another module are not covered.
 */
const exportedInitializers = (
  ts: Ts,
  file: SourceFile
): {initializer: Expression | undefined; name: string}[] =>
  file.statements.flatMap((statement) => {
    if (
      ts.isVariableStatement(statement) &&
      ts
        .getModifiers(statement)
        ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      return statement.declarationList.declarations.flatMap(
        ({initializer, name}) =>
          boundNames(ts, name).map((bound) => ({initializer, name: bound}))
      );
    }

    // A list with a module specifier names another file's bindings.
    if (
      !ts.isExportDeclaration(statement) ||
      statement.moduleSpecifier !== undefined ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      return [];
    }

    return statement.exportClause.elements.map(({name, propertyName}) => ({
      initializer: findDeclaration(ts, file, (propertyName ?? name).text)
        ?.declaration.initializer,
      name: name.text,
    }));
  });

/**
 * Tells whether an export name is a story under the meta's `includeStories` and
 * `excludeStories`. Reads only an array or regex literal; any other value is
 * ignored.
 */
const storyNameFilter = (
  ts: Ts,
  meta: CallExpression
): ((name: string) => boolean) => {
  const [argument] = meta.arguments;
  const properties =
    argument && ts.isObjectLiteralExpression(argument) ?
      argument.properties.filter((property) =>
        ts.isPropertyAssignment(property)
      )
    : [];

  const matcher = (key: string): ((name: string) => boolean) | undefined => {
    const value = properties.find(
      (property) => property.name.getText() === key
    )?.initializer;

    if (value && ts.isArrayLiteralExpression(value)) {
      const names = new Set(
        value.elements.flatMap((element) =>
          ts.isStringLiteral(element) ? [element.text] : []
        )
      );

      return (name) => names.has(name);
    }

    if (!value || !ts.isRegularExpressionLiteral(value)) return undefined;
    const end = value.text.lastIndexOf('/');
    // `g` and `y` would carry a match position from one name to the next.
    const pattern = new RegExp(
      value.text.slice(1, end),
      value.text.slice(end + 1).replaceAll(/[gy]/gu, '')
    );

    return (name) => pattern.test(name);
  };
  const included = matcher('includeStories');
  const excluded = matcher('excludeStories');

  return (name) => (included?.(name) ?? true) && !excluded?.(name);
};

/** The call an initializer is or reads a member from, at any depth and through any `!`. */
const callBehind = (
  ts: Ts,
  initializer: Expression
): CallExpression | undefined => {
  let current = unwrapExpression(ts, initializer);

  while (
    ts.isNonNullExpression(current) ||
    ts.isPropertyAccessExpression(current) ||
    ts.isElementAccessExpression(current)
  ) {
    current = unwrapExpression(ts, current.expression);
  }

  return ts.isCallExpression(current) ? current : undefined;
};

/**
 * Finds the stories in a CSF4 file that Storybook's indexer will not list,
 * because a call other than `<meta>.story(...)`, `.extend(...)` or
 * `.test(...)` builds them. Such a call can be to a factory another file
 * defines, which no inline can reach. Returns `known` plus each newly found
 * export name, with a note for each one added.
 */
export const unindexedStoryExports = (
  ts: Ts,
  source: string,
  {filePath, known}: {filePath: string; known?: readonly string[]}
): {notes: string[]; refusedExports?: readonly string[]} => {
  const file = parseSource(ts, source, filePath);
  const previewImport = findPreviewImport(ts, file);
  const meta = previewImport && findMetaBinding(ts, file, previewImport.name);

  if (!meta) return {notes: [], refusedExports: known};
  const isStory = storyNameFilter(ts, meta.call);
  const added = exportedInitializers(ts, file)
    .filter(({initializer, name}) => {
      const call = initializer && callBehind(ts, initializer);

      if (!call) return false;

      // The default export is the meta, never a story.
      if (name === 'default' || !isStory(name)) return false;
      const callee = call.expression;

      if (!ts.isPropertyAccessExpression(callee)) return true;
      const method = callee.name.text;

      return !(
        method === 'extend' ||
        method === 'test' ||
        (method === 'story' && callee.expression.getText() === meta.name)
      );
    })
    .map(({name}) => name)
    .filter((name) => !known?.includes(name));

  return {
    notes: added.map(
      (name) =>
        `could not inline the factory-built story ${name}: Storybook lists only a story built by meta.story() or .extend()`
    ),
    refusedExports:
      added.length > 0 ? [...(known ?? []), ...added] : (known ?? undefined),
  };
};
