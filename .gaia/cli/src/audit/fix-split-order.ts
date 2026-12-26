/**
 * Whether a top-level statement may move to a module that is evaluated before
 * the one it stood in: only when evaluating it has no effect and reads no
 * binding but a `const` or a function declaration that moved with it.
 */
import type {
  ClassDeclaration,
  Expression,
  Node,
  PropertyName,
  SourceFile,
  Statement,
} from 'typescript';
import type {Ts} from '../util/load-typescript.js';
import {boundNames, hasModifier} from '../util/typescript-nodes.js';

const EMPTY_COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);

const importedNames = (ts: Ts, statement: Statement): string[] => {
  if (ts.isImportEqualsDeclaration(statement)) return [statement.name.text];
  if (!ts.isImportDeclaration(statement)) return [];

  const {name, namedBindings} = statement.importClause ?? {};
  const named =
    namedBindings === undefined || ts.isNamespaceImport(namedBindings) ?
      [namedBindings?.name]
    : namedBindings.elements.map((element) => element.name);

  return [name, ...named].flatMap((found) => found?.text ?? []);
};

/** The names a module's own top level declares or imports, so that any other name is a global. */
export const topLevelNames = (ts: Ts, source: SourceFile): Set<string> =>
  new Set(
    source.statements.flatMap((statement): string[] => {
      if (ts.isVariableStatement(statement)) {
        return statement.declarationList.declarations.flatMap(({name}) =>
          boundNames(ts, name)
        );
      }

      if (
        ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isModuleDeclaration(statement)
      ) {
        return statement.name === undefined ? [] : [statement.name.text];
      }

      return importedNames(ts, statement);
    })
  );

const hasDecorator = (ts: Ts, node: Node): boolean =>
  ts.isDecorator(node) ||
  ts.forEachChild(node, (child) => hasDecorator(ts, child)) === true;

/** `statement` judged with the names its own module declares or imports, and the bindings `settled` before it runs where it now stands. */
const isFreeOfRunOrder = (
  ts: Ts,
  statement: Statement,
  {names, settled}: Record<'names' | 'settled', ReadonlySet<string>>
): boolean => {
  const isPlainName = (name: PropertyName | undefined): boolean =>
    name === undefined || !ts.isComputedPropertyName(name);

  const isSafe = (value: Expression | undefined): boolean => {
    if (
      value === undefined ||
      ts.isLiteralExpression(value) ||
      ts.isArrowFunction(value) ||
      ts.isFunctionExpression(value) ||
      ts.isOmittedExpression(value) ||
      value.kind === ts.SyntaxKind.TrueKeyword ||
      value.kind === ts.SyntaxKind.FalseKeyword ||
      value.kind === ts.SyntaxKind.NullKeyword
    ) {
      return true;
    }

    if (ts.isIdentifier(value)) {
      return value.text === 'undefined' || settled.has(value.text);
    }

    if (ts.isArrayLiteralExpression(value)) return value.elements.every(isSafe);

    if (ts.isObjectLiteralExpression(value)) {
      return value.properties.every(
        (property) =>
          isPlainName(property.name) &&
          (ts.isPropertyAssignment(property) ? isSafe(property.initializer)
          : ts.isShorthandPropertyAssignment(property) ? isSafe(property.name)
          : ts.isMethodDeclaration(property) || ts.isAccessor(property))
      );
    }

    if (ts.isTemplateExpression(value)) {
      return value.templateSpans.every((span) => isSafe(span.expression));
    }

    if (ts.isPrefixUnaryExpression(value)) return isSafe(value.operand);

    if (ts.isBinaryExpression(value)) {
      return isSafe(value.left) && isSafe(value.right);
    }

    if (ts.isConditionalExpression(value)) {
      return [value.condition, value.whenTrue, value.whenFalse].every(isSafe);
    }

    if (
      ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isSatisfiesExpression(value) ||
      ts.isNonNullExpression(value)
    ) {
      return isSafe(value.expression);
    }

    return (
      ts.isNewExpression(value) &&
      ts.isIdentifier(value.expression) &&
      EMPTY_COLLECTIONS.has(value.expression.text) &&
      !names.has(value.expression.text) &&
      (value.arguments ?? []).every(isSafe)
    );
  };

  const isSafeClass = (declaration: ClassDeclaration): boolean => {
    const parents = (declaration.heritageClauses ?? [])
      .filter(({token}) => token === ts.SyntaxKind.ExtendsKeyword)
      .flatMap(({types}) => types.map(({expression}) => expression));

    return (
      !hasDecorator(ts, declaration) &&
      parents.every(
        (parent) => ts.isIdentifier(parent) && !names.has(parent.text)
      ) &&
      declaration.members.every((member) => {
        if (ts.isClassStaticBlockDeclaration(member)) return false;
        if (!isPlainName(member.name)) return false;

        const isStatic =
          ts.isPropertyDeclaration(member) &&
          member.modifiers?.some(
            ({kind}) => kind === ts.SyntaxKind.StaticKeyword
          ) === true;

        return !isStatic || isSafe(member.initializer);
      })
    );
  };

  if (
    hasModifier(ts, statement, ts.SyntaxKind.DeclareKeyword) ||
    ts.isFunctionDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement)
  ) {
    return true;
  }

  if (ts.isClassDeclaration(statement)) return isSafeClass(statement);

  if (ts.isEnumDeclaration(statement)) {
    return statement.members.every(
      ({initializer, name}) => isPlainName(name) && isSafe(initializer)
    );
  }

  if (!ts.isVariableStatement(statement)) return false;

  const {declarations, flags} = statement.declarationList;

  // A `using` declaration disposes of its value when its module ends.
  return (
    (flags & ts.NodeFlags.Using) === 0 &&
    declarations.every(
      ({initializer, name}) => ts.isIdentifier(name) && isSafe(initializer)
    )
  );
};

const constantNames = (ts: Ts, statement: Statement): string[] =>
  (
    ts.isVariableStatement(statement) &&
    (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
    !hasModifier(ts, statement, ts.SyntaxKind.DeclareKeyword)
  ) ?
    statement.declarationList.declarations.flatMap(({name}) =>
      boundNames(ts, name)
    )
  : [];

/**
 * The texts among `moved` that are free of run order where they stand in the
 * new files: one may read a constant of that kind declared above it there, or a
 * function declared anywhere in the same file, since a declaration is hoisted.
 */
export const freeWhereMoved = (
  ts: Ts,
  {moved, names}: Record<'moved' | 'names', ReadonlySet<string>>,
  newFiles: readonly (readonly {statement: Statement; text: string}[])[]
): Set<string> => {
  const free = new Set<string>();

  for (const code of newFiles) {
    const settled = new Set(
      code.flatMap(({statement, text}) =>
        (
          moved.has(text) &&
          ts.isFunctionDeclaration(statement) &&
          !hasModifier(ts, statement, ts.SyntaxKind.DeclareKeyword)
        ) ?
          (statement.name?.text ?? [])
        : []
      )
    );

    for (const {statement, text} of code) {
      if (
        moved.has(text) &&
        isFreeOfRunOrder(ts, statement, {names, settled})
      ) {
        free.add(text);

        for (const name of constantNames(ts, statement)) settled.add(name);
      }
    }
  }

  return free;
};
