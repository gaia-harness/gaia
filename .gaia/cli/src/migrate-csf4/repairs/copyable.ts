import type {Node} from 'typescript';
import type {Ts} from './ast.js';
import {isAssignmentOperator} from './parameter-bindings.js';

/**
 * Whether `node` can be copied to each use: it calls, builds and writes nothing.
 * Getters and values reassigned between reads are not caught. Anything unlisted
 * counts as not copyable.
 */
export const isCopyable = (ts: Ts, node: Node): boolean => {
  const copyable = (child: Node): boolean => isCopyable(ts, child);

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

  if (ts.isTemplateExpression(node)) {
    return node.templateSpans.every(({expression}) => copyable(expression));
  }

  if (ts.isElementAccessExpression(node)) {
    return copyable(node.expression) && copyable(node.argumentExpression);
  }

  if (ts.isPrefixUnaryExpression(node)) {
    return (
      node.operator !== ts.SyntaxKind.PlusPlusToken &&
      node.operator !== ts.SyntaxKind.MinusMinusToken &&
      copyable(node.operand)
    );
  }

  if (ts.isBinaryExpression(node)) {
    return (
      !isAssignmentOperator(ts, node.operatorToken) &&
      copyable(node.left) &&
      copyable(node.right)
    );
  }

  if (ts.isConditionalExpression(node)) {
    return [node.condition, node.whenTrue, node.whenFalse].every(copyable);
  }

  return (
    (ts.isPropertyAccessExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isTypeOfExpression(node) ||
      ts.isVoidExpression(node)) &&
    copyable(node.expression)
  );
};
