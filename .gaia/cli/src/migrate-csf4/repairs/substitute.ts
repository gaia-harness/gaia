import type {Identifier, Node, ObjectLiteralExpression} from 'typescript';
import type {Ts} from './ast.js';
import {isCopyable} from './copyable.js';
import {
  boundNames,
  INTRINSIC_TAG,
  isJsxTagName,
  isNamePosition,
  isWritten,
} from './parameter-bindings.js';
import type {Binding, Bindings} from './parameter-bindings.js';
import {applyEdits} from './text-edits.js';
import type {TextEdit} from './text-edits.js';

/** An argument that needs no parentheses, except a number a member is read from. */
const SIMPLE_ARGUMENT = /^(?:[\w$.]+|'[^'\\]*'|"[^"\\]*"|`[^`\\$]*`)$/u;
const DOTTED_NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u;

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
      ts.isNoSubstitutionTemplateLiteral(argument))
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

/** `isDeferred`: the read may run later, more than once or not at all. */
type Reference = {isDeferred: boolean; name: string};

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

/** Whether the argument would break the reference's JSX tag or turn it into a DOM element. */
const breaksTag = (ts: Ts, node: Identifier, {text}: Binding): boolean => {
  let tag: Node = node;

  while (
    ts.isPropertyAccessExpression(tag.parent) &&
    tag.parent.expression === tag
  ) {
    tag = tag.parent;
  }

  if (!isJsxTagName(ts, tag)) return false;

  // A bare tag starting in lowercase turns into a DOM element.
  return !DOTTED_NAME.test(text) || (tag === node && INTRINSIC_TAG.test(text));
};

/**
 * Whether inlining would evaluate an argument with a visible effect or identity
 * other than exactly once. Evaluating a function literal has no effect, so only
 * a second read, which would make a second function, counts.
 */
const isReevaluated = (
  ts: Ts,
  bindings: Bindings,
  references: readonly Reference[]
): boolean =>
  [...bindings].some(([name, {node}]) => {
    if (!node || isCopyable(ts, node)) return false;
    const reads = references.filter((reference) => reference.name === name);

    return ts.isArrowFunction(node) || ts.isFunctionExpression(node) ?
        reads.length > 1
      : reads.length !== 1 || reads.some(({isDeferred}) => isDeferred);
  });

/**
 * `literal`'s text with each parameter reference replaced by its argument, or
 * undefined when the argument text cannot stand for the parameter: it is
 * written to, sits in a tag the argument cannot spell, or would be evaluated a
 * different number of times.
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

  const visit = (node: Node, scope: Bindings, isDeferred: boolean): void => {
    const inner = unshadowed(ts, node, scope);
    const binding = ts.isIdentifier(node) ? inner.get(node.text) : undefined;

    if (binding && ts.isIdentifier(node) && !isNamePosition(ts, node)) {
      references.push({isDeferred, name: node.text});

      if (isWritten(ts, node) || breaksTag(ts, node, binding)) unfit.push(node);
      const edit = referenceEdit(ts, node, {binding, offset});

      if (edit) edits.push(edit);
    }
    const isLater =
      isDeferred || ts.isFunctionLike(node) || ts.isClassLike(node);

    ts.forEachChild(node, (child) => {
      visit(child, inner, isLater || isConditional(ts, node, child));
    });
  };

  visit(literal, bindings, false);

  return unfit.length > 0 || isReevaluated(ts, bindings, references) ?
      undefined
    : applyEdits(source.slice(offset, literal.end), edits);
};
