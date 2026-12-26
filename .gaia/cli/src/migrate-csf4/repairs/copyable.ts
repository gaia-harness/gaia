import type {JsxChild, Node} from 'typescript';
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
 * Whether `node` can be copied to each use: it calls, builds and writes nothing.
 * A JSX element counts when what it holds does, because it renders the same
 * however often it is created. A function literal, alone or held by `node`,
 * counts only when `allowsFunctions` is set. Getters and values reassigned
 * between reads are not caught. Anything unlisted counts as not copyable.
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
