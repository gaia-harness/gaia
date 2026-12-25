/**
 * What inlining a story factory must not change: the meaning of the names its
 * parameters and the call's arguments carry.
 */
import type {
  BinaryOperatorToken,
  BindingName,
  CallExpression,
  Expression,
  Identifier,
  Node,
  ObjectLiteralExpression,
} from 'typescript';
import {unwrapExpression} from './ast.js';
import type {StoryFactory, Ts} from './ast.js';

export type Binding = {node: Expression | undefined; text: string};

export type Bindings = ReadonlyMap<string, Binding>;

/** JSX compiles an undotted tag starting in lowercase to a DOM element. */
export const INTRINSIC_TAG = /^[a-z][^.]*$/u;

export const isJsxTagName = (ts: Ts, node: Node): boolean => {
  const {parent} = node;

  return (
    (ts.isJsxOpeningElement(parent) ||
      ts.isJsxSelfClosingElement(parent) ||
      ts.isJsxClosingElement(parent)) &&
    parent.tagName === node
  );
};

/**
 * Whether `node` names a property, method, accessor, label, type, DOM element,
 * JSX attribute, parameter or variable rather than a value. Function, class and
 * enum names are missed.
 */
export const isNamePosition = (ts: Ts, node: Identifier): boolean => {
  const {parent, text} = node;

  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isJsxAttribute(parent) ||
      ts.isParameter(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent)) &&
      parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    ((ts.isLabeledStatement(parent) ||
      ts.isBreakStatement(parent) ||
      ts.isContinueStatement(parent)) &&
      parent.label === node) ||
    (ts.isTypeReferenceNode(parent) && parent.typeName === node) ||
    (isJsxTagName(ts, node) && INTRINSIC_TAG.test(text))
  );
};

/** Every name a parameter or variable binds, through any nesting of patterns. */
export const boundNames = (ts: Ts, name: BindingName): string[] =>
  ts.isIdentifier(name) ?
    [name.text]
  : name.elements.flatMap((element) =>
      ts.isBindingElement(element) ? boundNames(ts, element.name) : []
    );

type InnerBindings = {
  declarations: ReadonlySet<string>;
  parameters: ReadonlySet<string>;
};

/**
 * The names bound inside `node`: by a parameter list, or by a variable, a
 * catch binding, or a named function, class or enum.
 */
const innerBindings = (ts: Ts, node: Node): InnerBindings => {
  const declarations = new Set<string>();
  const parameters = new Set<string>();

  const visit = (child: Node): void => {
    if (ts.isParameter(child)) {
      for (const name of boundNames(ts, child.name)) parameters.add(name);
    } else if (ts.isVariableDeclaration(child)) {
      for (const name of boundNames(ts, child.name)) declarations.add(name);
    } else if (
      (ts.isFunctionDeclaration(child) ||
        ts.isFunctionExpression(child) ||
        ts.isClassDeclaration(child) ||
        ts.isClassExpression(child) ||
        ts.isEnumDeclaration(child)) &&
      child.name
    ) {
      declarations.add(child.name.text);
    }
    ts.forEachChild(child, visit);
  };

  visit(node);

  return {declarations, parameters};
};

/**
 * Whether a function or block from `node` up to `root` binds its name itself.
 * A binding this misses counts as an outside read, which only refuses more.
 */
const isBoundWithin = (ts: Ts, node: Identifier, root: Node): boolean => {
  for (let scope: Node = node.parent; ; scope = scope.parent) {
    const names =
      ts.isFunctionLike(scope) ?
        scope.parameters.flatMap(({name}) => boundNames(ts, name))
      : ts.isBlock(scope) ?
        scope.statements.flatMap((statement) =>
          ts.isVariableStatement(statement) ?
            statement.declarationList.declarations.flatMap(({name}) =>
              boundNames(ts, name)
            )
          : []
        )
      : [];

    if (names.includes(node.text)) return true;
    if (scope === root) return false;
  }
};

/** Every identifier `node` reads from outside itself. */
const outsideReads = (ts: Ts, node: Node): string[] => {
  const names: string[] = [];

  const visit = (child: Node): void => {
    if (
      ts.isIdentifier(child) &&
      !isNamePosition(ts, child) &&
      (child === node || !isBoundWithin(ts, child, node))
    ) {
      names.push(child.text);
    }
    ts.forEachChild(child, visit);
  };

  visit(node);

  return names;
};

/**
 * Whether substituting into `literal` could change what a name means: it
 * declares a factory parameter's name, which substitution does not treat as a
 * shadow, or it binds a name an argument reads, which could capture that
 * argument. Scope is ignored: a binding anywhere in `literal` counts.
 */
export const isCaptured = (
  ts: Ts,
  literal: ObjectLiteralExpression,
  bindings: Bindings
): boolean => {
  const {declarations, parameters} = innerBindings(ts, literal);

  return [...bindings].some(
    ([name, {node}]) =>
      declarations.has(name) ||
      (node !== undefined &&
        outsideReads(ts, node).some(
          (read) => declarations.has(read) || parameters.has(read)
        ))
  );
};

export const isAssignmentOperator = (
  ts: Ts,
  {kind}: BinaryOperatorToken
): boolean =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

/**
 * Whether `node` is written to, alone or inside a destructuring target. A
 * shorthand target's default that is `node` itself (`{key = id}`) counts too:
 * substitution cannot rewrite it.
 */
export const isWritten = (ts: Ts, node: Node): boolean => {
  const {parent} = node;

  if (ts.isBinaryExpression(parent)) {
    return (
      parent.left === node && isAssignmentOperator(ts, parent.operatorToken)
    );
  }

  if (
    ts.isPrefixUnaryExpression(parent) ||
    ts.isPostfixUnaryExpression(parent)
  ) {
    return (
      parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken
    );
  }

  if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) {
    return parent.initializer === node;
  }

  const isPatternPart =
    ts.isArrayLiteralExpression(parent) ||
    ts.isObjectLiteralExpression(parent) ||
    ts.isSpreadElement(parent) ||
    ts.isSpreadAssignment(parent) ||
    ts.isShorthandPropertyAssignment(parent) ||
    (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
    ts.isParenthesizedExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent);

  return isPatternPart && isWritten(ts, parent);
};

/**
 * Whether the argument is missing or written as `undefined` or `void 0`, so the
 * default applies. Any other expression giving `undefined` is missed.
 */
export const isOmitted = (
  ts: Ts,
  argument: Expression | undefined
): boolean => {
  if (!argument) return true;
  const value = unwrapExpression(ts, argument);

  return ts.isIdentifier(value) ?
      value.text === 'undefined'
    : ts.isVoidExpression(value) && ts.isLiteralExpression(value.expression);
};

/** Whether a default the call falls back to reads a parameter. */
export const hasDependentDefault = (
  ts: Ts,
  {
    bindings,
    call,
    factory,
  }: {bindings: Bindings; call: CallExpression; factory: StoryFactory}
): boolean =>
  factory.node.parameters.some(
    ({initializer}, index) =>
      initializer !== undefined &&
      isOmitted(ts, call.arguments[index]) &&
      outsideReads(ts, initializer).some((name) => bindings.has(name))
  );
