import type {Expression, JsxChild, Node} from 'typescript';
import {unwrapExpression} from './ast.js';
import type {Ts} from './ast.js';
import {isAssignmentOperator, isUpdateOperator} from './parameter-bindings.js';

/** Whether every attribute value, spread and child a JSX node holds passes. */
const isCopyableJsx = (
  ts: Ts,
  node: JsxChild,
  checkChild: (child: Node) => boolean
): boolean => {
  if (ts.isJsxText(node)) return true;

  if (ts.isJsxExpression(node)) {
    return node.expression === undefined || checkChild(node.expression);
  }

  if (ts.isJsxFragment(node)) return node.children.every(checkChild);
  const {attributes} = ts.isJsxElement(node) ? node.openingElement : node;
  const hasCopyableAttributes = attributes.properties.every((property) => {
    const value =
      ts.isJsxSpreadAttribute(property) ?
        property.expression
      : property.initializer;

    return value === undefined || checkChild(value);
  });

  return (
    hasCopyableAttributes &&
    (!ts.isJsxElement(node) || node.children.every(checkChild))
  );
};

/**
 * Whether the text of `node` shows it cannot evaluate to `undefined`, so a
 * parameter given it never falls back to its default. Anything unlisted, such
 * as a name, member read or call, counts as possibly `undefined`.
 */
export const isDefined = (ts: Ts, node: Expression): boolean => {
  const value = unwrapExpression(ts, node);

  if (ts.isNonNullExpression(value)) return isDefined(ts, value.expression);

  // `&&`, `||`, `??`, a comma and `=` give one of their operands, which may be
  // `undefined`. Compound assignments such as `+=` are refused with them; every
  // other operator computes a value.
  if (ts.isBinaryExpression(value)) {
    return (
      !isAssignmentOperator(ts, value.operatorToken) &&
      ![
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.CommaToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(value.operatorToken.kind)
    );
  }

  return (
    ts.isNewExpression(value) ||
    ts.isTypeOfExpression(value) ||
    ts.isClassExpression(value) ||
    ts.isLiteralExpression(value) ||
    ts.isTemplateExpression(value) ||
    ts.isPrefixUnaryExpression(value) ||
    ts.isArrowFunction(value) ||
    ts.isFunctionExpression(value) ||
    ts.isObjectLiteralExpression(value) ||
    ts.isArrayLiteralExpression(value) ||
    ts.isJsxElement(value) ||
    ts.isJsxSelfClosingElement(value) ||
    ts.isJsxFragment(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  );
};

/**
 * Whether `node` is itself a call, a write or a decorator; its children are not
 * checked.
 */
export const runsCode = (ts: Ts, node: Node): boolean =>
  ts.isCallExpression(node) ||
  ts.isNewExpression(node) ||
  ts.isTaggedTemplateExpression(node) ||
  ts.isAwaitExpression(node) ||
  ts.isDeleteExpression(node) ||
  ts.isDecorator(node) ||
  (ts.isBinaryExpression(node) &&
    isAssignmentOperator(ts, node.operatorToken)) ||
  ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    isUpdateOperator(ts, node.operator));

/**
 * Whether evaluating `node` runs a call or a write. A function does not run
 * then, only its computed name and decorators, while a class's static fields,
 * static blocks, computed names, decorators and `extends` clause do. A class's
 * instance field initializer counts too, though it runs only on `new`, which
 * only refuses more.
 */
export const runsWhenEvaluated = (ts: Ts, node: Node): boolean => {
  if (ts.isFunctionLike(node)) {
    const isDecorated = [node, ...node.parameters].some(
      (part) =>
        ts.canHaveDecorators(part) && ts.getDecorators(part) !== undefined
    );

    return (
      isDecorated ||
      (node.name !== undefined &&
        ts.isComputedPropertyName(node.name) &&
        runsWhenEvaluated(ts, node.name))
    );
  }

  return (
    runsCode(ts, node) ||
    (ts.forEachChild(
      node,
      (child) => runsWhenEvaluated(ts, child) || undefined
    ) ??
      false)
  );
};

/**
 * Whether `node` can be copied to each use: it calls, builds and writes nothing.
 * A JSX element counts when what it holds does, because it renders the same
 * however often it is created. A function literal, alone or held by `node`,
 * counts only when `allowsFunctions` is set. Getters are not caught, and a name
 * counts even when the file reassigns it: substitution refuses such a name where
 * its value may have changed by the time it is read. Anything unlisted counts as not copyable.
 */
export const isCopyable = (
  ts: Ts,
  node: Node,
  {allowsFunctions = false}: {allowsFunctions?: boolean} = {}
): boolean => {
  const checkChild = (child: Node): boolean =>
    isCopyable(ts, child, {allowsFunctions});

  if (
    ts.isIdentifier(node) ||
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword ||
    node.kind === ts.SyntaxKind.ThisKeyword
  ) {
    return true;
  }

  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return allowsFunctions;
  }

  if (
    ts.isJsxText(node) ||
    ts.isJsxExpression(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxElement(node) ||
    ts.isJsxFragment(node)
  ) {
    return isCopyableJsx(ts, node, checkChild);
  }

  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.every(({expression}) => checkChild(expression));
  }

  if (ts.isElementAccessExpression(node)) {
    return checkChild(node.expression) && checkChild(node.argumentExpression);
  }

  if (ts.isPrefixUnaryExpression(node)) {
    return !isUpdateOperator(ts, node.operator) && checkChild(node.operand);
  }

  if (ts.isBinaryExpression(node)) {
    return (
      !isAssignmentOperator(ts, node.operatorToken) &&
      checkChild(node.left) &&
      checkChild(node.right)
    );
  }

  if (ts.isConditionalExpression(node)) {
    return [node.condition, node.whenTrue, node.whenFalse].every(checkChild);
  }

  return (
    (ts.isPropertyAccessExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isTypeOfExpression(node) ||
      ts.isVoidExpression(node)) &&
    checkChild(node.expression)
  );
};
