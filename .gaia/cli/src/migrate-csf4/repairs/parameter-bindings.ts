/**
 * What inlining a story factory must not change: the meaning of the names its
 * parameters and the call's arguments carry. It also decides whether an
 * argument's text can stand where a parameter does.
 */
import type {
  BinaryOperatorToken,
  BindingName,
  CallExpression,
  Expression,
  Identifier,
  Node,
  ObjectLiteralExpression,
  SyntaxKind,
} from 'typescript';
import {unwrapExpression} from './ast.js';
import type {StoryFactory, Ts} from './ast.js';

export type Binding = {node: Expression | undefined; text: string};

export type Bindings = ReadonlyMap<string, Binding>;

/**
 * Whether `node` names a property, method, accessor, type member, JSX
 * attribute, intrinsic JSX tag, named tuple member, label, parameter,
 * variable, the `meta` of `import.meta` or the right side of a qualified type
 * name rather than a value. Other names, such as those of functions,
 * classes, enums and type declarations, are missed here; `isCaptured` refuses
 * the inline when one of those carries a parameter's name.
 */
export const isNamePosition = (ts: Ts, node: Identifier): boolean => {
  const {parent, text} = node;

  // Both halves of `xlink:href` are part of the written name.
  if (ts.isJsxNamespacedName(parent)) return true;

  // A lowercase tag is an HTML element; a capitalized one reads a value.
  if (
    (ts.isJsxOpeningElement(parent) ||
      ts.isJsxSelfClosingElement(parent) ||
      ts.isJsxClosingElement(parent)) &&
    parent.tagName === node
  ) {
    return /^[a-z]/.test(text);
  }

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
      ts.isBindingElement(parent) ||
      ts.isNamedTupleMember(parent) ||
      ts.isMetaProperty(parent)) &&
      parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    ((ts.isLabeledStatement(parent) ||
      ts.isBreakStatement(parent) ||
      ts.isContinueStatement(parent)) &&
      parent.label === node)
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

/** Whether `node` is a parameter of a type, which binds nothing at run time. */
const isTypeSignatureParameter = (ts: Ts, {parent}: Node): boolean =>
  ts.isFunctionTypeNode(parent) ||
  ts.isConstructorTypeNode(parent) ||
  ts.isCallSignatureDeclaration(parent) ||
  ts.isConstructSignatureDeclaration(parent) ||
  ts.isMethodSignature(parent) ||
  ts.isIndexSignatureDeclaration(parent);

/**
 * The names bound inside `node`: by a parameter list outside a type, or by a
 * variable, a catch binding, a named function, class or enum, an enum member,
 * or a type alias, interface or type parameter.
 */
const innerBindings = (ts: Ts, node: Node): InnerBindings => {
  const declarations = new Set<string>();
  const parameters = new Set<string>();

  const visit = (child: Node): void => {
    if (ts.isParameter(child) && !isTypeSignatureParameter(ts, child)) {
      for (const name of boundNames(ts, child.name)) parameters.add(name);
    } else if (ts.isVariableDeclaration(child)) {
      for (const name of boundNames(ts, child.name)) declarations.add(name);
    } else if (
      (ts.isFunctionDeclaration(child) ||
        ts.isFunctionExpression(child) ||
        ts.isClassDeclaration(child) ||
        ts.isClassExpression(child) ||
        ts.isEnumDeclaration(child) ||
        ts.isTypeAliasDeclaration(child) ||
        ts.isInterfaceDeclaration(child) ||
        ts.isTypeParameterDeclaration(child)) &&
      child.name
    ) {
      declarations.add(child.name.text);
    } else if (ts.isEnumMember(child) && ts.isIdentifier(child.name)) {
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
  for (
    let child: Node = node, scope: Node = node.parent;
    ;
    child = scope, scope = scope.parent
  ) {
    // A computed name and a decorator do not see a method's parameters.
    const isOutside = ts.isComputedPropertyName(child) || ts.isDecorator(child);
    const names =
      ts.isFunctionLike(scope) ?
        isOutside ? []
        : scope.parameters.flatMap(({name}) => boundNames(ts, name))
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
export const outsideReads = (ts: Ts, node: Node): string[] => {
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

export const isUpdateOperator = (ts: Ts, operator: SyntaxKind): boolean =>
  operator === ts.SyntaxKind.PlusPlusToken ||
  operator === ts.SyntaxKind.MinusMinusToken;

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
    return isUpdateOperator(ts, parent.operator);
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
 * Whether the argument is missing or written as `undefined` or as `void` of a
 * number or string, such as `void 0`, so the default applies. An expression
 * giving `undefined` another way, such as a call, is missed; the inliner
 * refuses those for a defaulted parameter.
 */
export const isOmitted = (
  ts: Ts,
  argument: Expression | undefined
): boolean => {
  if (!argument) return true;
  let value = unwrapExpression(ts, argument);

  while (ts.isNonNullExpression(value)) {
    value = unwrapExpression(ts, value.expression);
  }

  return ts.isIdentifier(value) ?
      value.text === 'undefined'
    : ts.isVoidExpression(value) && ts.isLiteralExpression(value.expression);
};

/** Whether `node` reads the `arguments` object of the function around it. */
const readsArguments = (ts: Ts, node: Node): boolean => {
  if (ts.isIdentifier(node)) {
    return node.text === 'arguments' && !isNamePosition(ts, node);
  }

  // Any function but an arrow has an `arguments` object of its own.
  if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) return false;

  return (
    ts.forEachChild(node, (child) => readsArguments(ts, child) || undefined) ??
    false
  );
};

/**
 * Whether `node` reads something only the factory function defines, so it
 * means nothing once moved out: a type parameter or its `arguments` object.
 */
export const readsFactoryScope = (
  ts: Ts,
  node: Node,
  factory: StoryFactory
): boolean => {
  const typeNames = new Set(
    factory.node.typeParameters?.map(({name}) => name.text)
  );

  return (
    outsideReads(ts, node).some((name) => typeNames.has(name)) ||
    (!ts.isArrowFunction(factory.node) && readsArguments(ts, node))
  );
};

/**
 * An argument a `typeof` or a member tag can name: `a` or `a.b`. A keyword
 * literal looks like a name, but `typeof true` is a type error.
 */
const ENTITY_NAME =
  /^(?!(?:true|false|null|this)(?![\w$]))[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u;

/** An argument a JSX tag can be: `Name` or `a.b`, never an HTML element. */
const COMPONENT_NAME =
  /^(?:[A-Z][\w$]*|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)$/u;

/** Whether `node` is the name a `typeof` type reads, or the start of it. */
const isTypeQueryName = (ts: Ts, node: Node): boolean => {
  const {parent} = node;

  if (ts.isQualifiedName(parent)) return isTypeQueryName(ts, parent);

  return ts.isTypeQueryNode(parent) && parent.exprName === node;
};

const isInsideType = (ts: Ts, node: Node): boolean => {
  for (let child = node; !ts.isSourceFile(child); child = child.parent) {
    // A class's `extends` clause is a type node that reads a value.
    if (ts.isTypeNode(child) && !ts.isExpressionWithTypeArguments(child)) {
      return true;
    }
  }

  return false;
};

/** Whether `text` can stand where `node` is, as a JSX tag or inside a type. */
export const fitsPosition = (ts: Ts, node: Node, text: string): boolean => {
  if (isInsideType(ts, node)) {
    return isTypeQueryName(ts, node) && ENTITY_NAME.test(text);
  }
  let tag = node;

  while (
    ts.isPropertyAccessExpression(tag.parent) &&
    tag.parent.expression === tag
  ) {
    tag = tag.parent;
  }
  const {parent} = tag;
  const isTag =
    (ts.isJsxOpeningElement(parent) ||
      ts.isJsxSelfClosingElement(parent) ||
      ts.isJsxClosingElement(parent)) &&
    parent.tagName === tag;

  if (!isTag) return true;

  return (tag === node ? COMPONENT_NAME : ENTITY_NAME).test(text);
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
