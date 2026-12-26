import type {Identifier, Node, ObjectLiteralExpression} from 'typescript';
import type {Ts} from './ast.js';
import {isCopyable} from './copyable.js';
import {
  boundNames,
  fitsPosition,
  isAssignmentOperator,
  isNamePosition,
  isUpdateOperator,
  isWritten,
} from './parameter-bindings.js';
import type {Binding, Bindings} from './parameter-bindings.js';
import {applyEdits} from './text-edits.js';
import type {TextEdit} from './text-edits.js';

/** An argument that needs no parentheses, except a number a member is read from. */
const SIMPLE_ARGUMENT = /^(?:[\w$.]+|'[^'\\]*'|"[^"\\]*"|`[^`\\$]*`)$/u;

const escapeTemplateText = (text: string): string =>
  text.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${');

/** The edit replacing one parameter reference, relative to `offset`. */
const referenceEdit = (
  ts: Ts,
  node: Identifier,
  {binding, offset}: {binding: Binding; offset: number}
): TextEdit | undefined => {
  const {parent} = node;
  const start = node.getStart() - offset;
  const end = node.end - offset;
  const argument = binding.node;

  if (ts.isShorthandPropertyAssignment(parent)) {
    return {end, start, text: `${node.text}: ${binding.text}`};
  }

  if (
    ts.isTemplateSpan(parent) &&
    // A tag function receives the text and the values apart.
    !ts.isTaggedTemplateExpression(parent.parent.parent) &&
    argument &&
    (ts.isStringLiteral(argument) ||
      ts.isNoSubstitutionTemplateLiteral(argument)) &&
    // Joined to the text around it, either end could form a new `${`, and
    // nothing at all would join the two sides to each other.
    argument.text !== '' &&
    !argument.text.startsWith('{') &&
    !argument.text.endsWith('$')
  ) {
    const template = parent.parent;
    const index = template.templateSpans.indexOf(parent);
    const previous =
      index === 0 ? template.head : template.templateSpans[index - 1]?.literal;

    // `${` closes the text before the span and `}` opens the text after it,
    // so the replaced range runs from the one to the other.
    return previous ?
        {
          end: parent.literal.getStart() + 1 - offset,
          start: previous.end - 2 - offset,
          text: escapeTemplateText(argument.text),
        }
      : undefined;
  }
  // `3.toString()` does not parse.
  const isNumberRead =
    argument !== undefined &&
    ts.isNumericLiteral(argument) &&
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === node;
  const text =
    SIMPLE_ARGUMENT.test(binding.text) && !isNumberRead ?
      binding.text
    : `(${binding.text})`;

  return {end, start, text};
};

/** `scope` without the names a function's own parameters shadow. */
const unshadowed = (ts: Ts, node: Node, scope: Bindings): Bindings => {
  if (!ts.isFunctionLike(node)) return scope;
  const shadowed = new Set(
    node.parameters.flatMap((parameter) => boundNames(ts, parameter.name))
  );

  return [...scope.keys()].some((name) => shadowed.has(name)) ?
      new Map([...scope].filter(([name]) => !shadowed.has(name)))
    : scope;
};

/**
 * `isDeferred`: the read may run later, more than once or not at all.
 * `isAfterEffect`: the literal runs a call or a write before the read.
 */
type Reference = {isAfterEffect: boolean; isDeferred: boolean; name: string};

/** Whether evaluating `node` can do something another expression can see. */
const runsCode = (ts: Ts, node: Node): boolean =>
  ts.isCallExpression(node) ||
  ts.isNewExpression(node) ||
  ts.isTaggedTemplateExpression(node) ||
  ts.isAwaitExpression(node) ||
  ts.isDeleteExpression(node) ||
  (ts.isBinaryExpression(node) &&
    isAssignmentOperator(ts, node.operatorToken)) ||
  ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    isUpdateOperator(ts, node.operator));

/** Whether `node` evaluates `child` only some of the time. */
const isConditional = (ts: Ts, node: Node, child: Node): boolean => {
  if (ts.isConditionalExpression(node)) return child !== node.condition;

  if (ts.isBinaryExpression(node)) {
    const {kind} = node.operatorToken;
    const isShortCircuit = [
      ts.SyntaxKind.AmpersandAmpersandEqualsToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarEqualsToken,
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionEqualsToken,
      ts.SyntaxKind.QuestionQuestionToken,
    ].includes(kind);

    return isShortCircuit && child === node.right;
  }

  return ts.isOptionalChain(node) && child !== node.getChildAt(0);
};

/**
 * Whether inlining would evaluate an argument with a visible effect or identity
 * other than exactly once, or out of the order the call evaluates it in, which
 * is the order of `bindings`. A function literal read once is inlined even
 * inside a function, where each run gives it a new identity, a difference
 * accepted so that common callback factories convert.
 */
const isReevaluated = (
  ts: Ts,
  bindings: Bindings,
  references: readonly Reference[]
): boolean => {
  const effectful: string[] = [];
  const isRepeated = [...bindings].some(([name, {node}]) => {
    if (!node || isCopyable(ts, node)) return false;
    const reads = references.filter((reference) => reference.name === name);

    if (isCopyable(ts, node, {allowsFunctions: true})) return reads.length > 1;
    effectful.push(name);

    return (
      reads.length !== 1 ||
      reads.some(({isAfterEffect, isDeferred}) => isAfterEffect || isDeferred)
    );
  });
  const readOrder = references
    .map(({name}) => name)
    .filter((name) => effectful.includes(name));

  return (
    isRepeated || readOrder.some((name, index) => name !== effectful[index])
  );
};

/**
 * `literal`'s text with each parameter reference replaced by its argument, or
 * undefined when a parameter is written to, an argument's text cannot stand
 * where its parameter does, or an argument would be evaluated a different
 * number of times or in a different order.
 */
export const substitute = (
  ts: Ts,
  source: string,
  {bindings, literal}: {bindings: Bindings; literal: ObjectLiteralExpression}
): string | undefined => {
  const edits: TextEdit[] = [];
  const references: Reference[] = [];
  const offset = literal.getStart();
  const unfit: Node[] = [];
  let hasRunCode = false;

  const visit = (
    node: Node,
    scope: Bindings,
    {isDeferred, isInFunction}: {isDeferred: boolean; isInFunction: boolean}
  ): void => {
    const inner = unshadowed(ts, node, scope);
    const binding = ts.isIdentifier(node) ? inner.get(node.text) : undefined;

    if (binding && ts.isIdentifier(node) && !isNamePosition(ts, node)) {
      references.push({
        isAfterEffect: hasRunCode,
        isDeferred,
        name: node.text,
      });

      if (isWritten(ts, node) || !fitsPosition(ts, node, binding.text)) {
        unfit.push(node);
      }
      const edit = referenceEdit(ts, node, {binding, offset});

      if (edit) edits.push(edit);
    }
    const isBody = ts.isFunctionLike(node) || ts.isClassLike(node);

    ts.forEachChild(node, (child) => {
      visit(child, inner, {
        isDeferred: isDeferred || isBody || isConditional(ts, node, child),
        isInFunction: isInFunction || isBody,
      });
    });

    // After the children: a call runs once its arguments are evaluated.
    if (!isInFunction && runsCode(ts, node)) hasRunCode = true;
  };

  visit(literal, bindings, {isDeferred: false, isInFunction: false});

  return unfit.length > 0 || isReevaluated(ts, bindings, references) ?
      undefined
    : applyEdits(source.slice(offset, literal.end), edits);
};
