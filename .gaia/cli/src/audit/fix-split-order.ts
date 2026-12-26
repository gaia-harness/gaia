/**
 * Whether a top-level statement may move to a module that is evaluated before
 * the one it stood in: only when evaluating it has no effect, uses no binding
 * of its module but a `const` or a function declaration that moved with it, and
 * reads what such a `const` holds only when that is a primitive.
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

/** The expression inside parentheses or a type-only wrapper, or undefined. */
const wrappedExpression = (
  ts: Ts,
  value: Expression
): Expression | undefined =>
  (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    ts.isNonNullExpression(value)
  ) ?
    value.expression
  : undefined;

/** Whether `value` is a primitive, so reading it reads nothing that can change. `primitives` names the constants that hold one. */
const isPrimitive = (
  ts: Ts,
  value: Expression,
  primitives: ReadonlySet<string>
): boolean => {
  const is = (inner: Expression): boolean => isPrimitive(ts, inner, primitives);
  const wrapped = wrappedExpression(ts, value);

  if (wrapped !== undefined) return is(wrapped);

  if (ts.isIdentifier(value)) {
    return value.text === 'undefined' || primitives.has(value.text);
  }

  if (ts.isBinaryExpression(value)) return is(value.left) && is(value.right);

  if (ts.isConditionalExpression(value)) {
    return is(value.whenTrue) && is(value.whenFalse);
  }

  return (
    (ts.isLiteralExpression(value) && !ts.isRegularExpressionLiteral(value)) ||
    ts.isTemplateExpression(value) ||
    ts.isPrefixUnaryExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  );
};

/**
 * Whether a collection's argument is safe, judged by `isSafe`. A collection
 * stores a listed element by identity, but a map reads each entry's key and
 * value, and any other argument is read to list its elements.
 */
const isSafeEntries = (
  ts: Ts,
  value: Expression,
  {
    isKeyed,
    isSafe,
  }: {
    isKeyed: boolean;
    isSafe: (inner: Expression, isRead: boolean) => boolean;
  }
): boolean => {
  const wrapped = wrappedExpression(ts, value);

  if (wrapped !== undefined) {
    return isSafeEntries(ts, wrapped, {isKeyed, isSafe});
  }

  if (!ts.isArrayLiteralExpression(value)) return isSafe(value, true);

  return value.elements.every((element) =>
    isKeyed && ts.isArrayLiteralExpression(element) ?
      element.elements.every((part) => isSafe(part, false))
    : isSafe(element, isKeyed)
  );
};

/** What is known where a statement stands: the names its module declares or imports, the bindings already set when it runs (hoisted functions included), and those of them that hold a primitive. */
type Known = Record<'names' | 'primitives' | 'settled', ReadonlySet<string>>;

/** Whether `statement` may run where it now stands. */
const isFreeOfRunOrder = (
  ts: Ts,
  statement: Statement,
  {names, primitives, settled}: Known
): boolean => {
  const isPlainName = (name: PropertyName | undefined): boolean =>
    name === undefined || !ts.isComputedPropertyName(name);

  // `isRead` is set where the module reads what the value holds while it loads,
  // so only a primitive's name is safe there. Elsewhere the value is only
  // stored, and any settled name is.
  const isSafe = (value: Expression | undefined, isRead: boolean): boolean => {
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
      return (
        value.text === 'undefined' ||
        (isRead ? primitives : settled).has(value.text)
      );
    }

    const isHeld = (inner: Expression): boolean => isSafe(inner, isRead);
    const isOperand = (inner: Expression): boolean => isSafe(inner, true);

    if (ts.isArrayLiteralExpression(value)) return value.elements.every(isHeld);

    if (ts.isObjectLiteralExpression(value)) {
      return value.properties.every(
        (property) =>
          isPlainName(property.name) &&
          (ts.isPropertyAssignment(property) ? isHeld(property.initializer)
          : ts.isShorthandPropertyAssignment(property) ? isHeld(property.name)
          : ts.isMethodDeclaration(property) || ts.isAccessor(property))
      );
    }

    if (ts.isTemplateExpression(value)) {
      return value.templateSpans.every((span) => isOperand(span.expression));
    }

    if (ts.isPrefixUnaryExpression(value)) return isOperand(value.operand);

    if (ts.isBinaryExpression(value)) {
      return isOperand(value.left) && isOperand(value.right);
    }

    if (ts.isConditionalExpression(value)) {
      return (
        isOperand(value.condition) &&
        isHeld(value.whenTrue) &&
        isHeld(value.whenFalse)
      );
    }

    const wrapped = wrappedExpression(ts, value);

    if (wrapped !== undefined) return isHeld(wrapped);

    if (
      !ts.isNewExpression(value) ||
      !ts.isIdentifier(value.expression) ||
      !EMPTY_COLLECTIONS.has(value.expression.text) ||
      names.has(value.expression.text)
    ) {
      return false;
    }

    const isKeyed = value.expression.text.endsWith('Map');

    return (value.arguments ?? []).every((argument) =>
      isSafeEntries(ts, argument, {isKeyed, isSafe})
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

        return !isStatic || isSafe(member.initializer, false);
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
      ({initializer, name}) => isPlainName(name) && isSafe(initializer, true)
    );
  }

  if (!ts.isVariableStatement(statement)) return false;

  const {declarations, flags} = statement.declarationList;

  // A `using` declaration disposes of its value when its module ends.
  return (
    (flags & ts.NodeFlags.Using) === 0 &&
    declarations.every(
      ({initializer, name}) =>
        ts.isIdentifier(name) && isSafe(initializer, false)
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

/** The constants among `statement`'s that hold a primitive. */
const primitiveNames = (
  ts: Ts,
  statement: Statement,
  primitives: ReadonlySet<string>
): string[] => {
  if (!ts.isVariableStatement(statement)) return [];

  const constants = new Set(constantNames(ts, statement));

  return statement.declarationList.declarations.flatMap(
    ({initializer, name}) =>
      (
        ts.isIdentifier(name) &&
        constants.has(name.text) &&
        initializer !== undefined &&
        isPrimitive(ts, initializer, primitives)
      ) ?
        name.text
      : []
  );
};

/**
 * The texts among `moved` that are free of run order where they stand in the
 * new files: one may store a constant of that kind declared above it there, or a
 * function declared anywhere in the same file, since a declaration is hoisted.
 * It may read what such a constant holds only when that is a primitive.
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

    const primitives = new Set<string>();

    for (const {statement, text} of code) {
      if (
        moved.has(text) &&
        isFreeOfRunOrder(ts, statement, {names, primitives, settled})
      ) {
        free.add(text);

        for (const name of constantNames(ts, statement)) settled.add(name);

        for (const name of primitiveNames(ts, statement, primitives)) {
          primitives.add(name);
        }
      }
    }
  }

  return free;
};
