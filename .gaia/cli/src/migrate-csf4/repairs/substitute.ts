import type {
  Expression,
  Identifier,
  Node,
  ObjectLiteralExpression,
} from 'typescript';
import {unwrapExpression} from './ast.js';
import type {Ts} from './ast.js';
import {isCopyable} from './copyable.js';
import {
  boundNames,
  fitsPosition,
  isAssignmentOperator,
  isNamePosition,
  isUpdateOperator,
  isWritten,
  outsideReads,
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
    // A template reads a carriage return in its own text as a line feed.
    !argument.text.includes('\r') &&
    // Joined to the text around it, either end could form a new `${`, and an
    // empty string would let the text on its two sides form one.
    argument.text !== '' &&
    !argument.text.startsWith('{') &&
    !argument.text.endsWith('$')
  ) {
    const template = parent.parent;
    const index = template.templateSpans.indexOf(parent);
    const previous =
      index === 0 ? template.head : template.templateSpans[index - 1]?.literal;

    // A digit joined to a closing `\0` makes an octal escape, which a template
    // does not parse.
    const isOctal =
      /^\d/u.test(argument.text) &&
      /(?<!\\)(?:\\\\)*\\0\$\{$/u.test(previous?.getText() ?? '');

    // `${` closes the text before the span and `}` opens the text after it,
    // so the replaced range runs from the one to the other.
    if (!isOctal) {
      return previous ?
          {
            end: parent.literal.getStart() + 1 - offset,
            start: previous.end - 2 - offset,
            text: escapeTemplateText(argument.text),
          }
        : undefined;
    }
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
type Reference = {
  isAfterEffect: boolean;
  isDeferred: boolean;
  isInFunction: boolean;
  name: string;
};

/** Whether `node` or anything it holds passes `matches`. */
const holds = (
  ts: Ts,
  node: Node,
  matches: (child: Node) => boolean
): boolean =>
  matches(node) ||
  (ts.forEachChild(node, (child) => holds(ts, child, matches) || undefined) ??
    false);

/**
 * The names `file` writes to other than in their declaration. Scope is ignored,
 * so a write to another variable of the same name counts.
 */
export const writtenNames = (ts: Ts, file: Node): Set<string> => {
  const names = new Set<string>();
  holds(ts, file, (node) => {
    if (ts.isIdentifier(node) && isWritten(ts, node)) names.add(node.text);

    return false;
  });

  return names;
};

/** Whether `node` reads the `this` of the code around it. */
const readsOuterThis = (ts: Ts, node: Node): boolean => {
  if (node.kind === ts.SyntaxKind.ThisKeyword) return true;

  // Any function but an arrow has a `this` of its own; a computed name is
  // evaluated outside it. A class's fields and static blocks have their own
  // `this` too, but count here, which only refuses more.
  if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) {
    return (
      node.name !== undefined &&
      ts.isComputedPropertyName(node.name) &&
      readsOuterThis(ts, node.name)
    );
  }

  return (
    ts.forEachChild(node, (child) => readsOuterThis(ts, child) || undefined) ??
    false
  );
};

/**
 * Whether copying `node` to `reads` could change what it means: inside a
 * function, or after a call or write the literal runs, a reassigned variable may
 * hold another value; inside a function, `this` may be the function's own.
 * `this` read more than once is refused even outside a function.
 */
const isRebound = (
  ts: Ts,
  node: Node,
  {reads, reassigned}: {reads: Reference[]; reassigned: ReadonlySet<string>}
): boolean => {
  const isInFunction = reads.some((read) => read.isInFunction);
  const holdsThis = readsOuterThis(ts, node);
  const holdsReassigned = outsideReads(ts, node).some((name) =>
    reassigned.has(name)
  );

  return (
    (holdsThis && (isInFunction || reads.length > 1)) ||
    (holdsReassigned &&
      (isInFunction || reads.some((read) => read.isAfterEffect)))
  );
};

/** Whether `node` is called or tags a template, under any type or parentheses. */
const isCalled = (ts: Ts, node: Node): boolean => {
  const {parent} = node;

  if (ts.isCallExpression(parent)) return parent.expression === node;

  if (ts.isTaggedTemplateExpression(parent)) return parent.tag === node;

  return (
    (ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isNonNullExpression(parent)) &&
    isCalled(ts, parent)
  );
};

/** Whether calling a copy of `argument` would give the function another `this`. */
const isMemberRead = (ts: Ts, argument: Expression | undefined): boolean => {
  if (!argument) return false;
  const value = unwrapExpression(ts, argument);

  if (ts.isNonNullExpression(value)) return isMemberRead(ts, value.expression);

  return (
    ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)
  );
};

/** Whether `node` is itself a call or a write; its children are not checked. */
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

/**
 * Whether evaluating `node` runs a call or a write. A function does not run
 * then, only its computed name, while a class's static fields, static blocks,
 * computed names and `extends` clause do. A class's instance field initializer
 * counts too, though it runs only on `new`, which only refuses more.
 */
const runsWhenEvaluated = (ts: Ts, node: Node): boolean => {
  if (ts.isFunctionLike(node)) {
    return (
      node.name !== undefined &&
      ts.isComputedPropertyName(node.name) &&
      runsWhenEvaluated(ts, node.name)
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
 * other than exactly once, or one with an effect out of the order the call
 * evaluates it in, which is the order of `bindings`. Also true when moving an
 * argument could change what it means (`isRebound`). A function literal read
 * once is inlined even inside a function, where each run gives it a new
 * identity, a difference accepted so that common callback factories convert.
 */
const isReevaluated = (
  ts: Ts,
  bindings: Bindings,
  {
    reassigned,
    references,
  }: {reassigned: ReadonlySet<string>; references: readonly Reference[]}
): boolean => {
  const effectful: string[] = [];
  const isRepeated = [...bindings].some(([name, {node}]) => {
    if (!node) return false;
    const reads = references.filter((reference) => reference.name === name);

    if (isRebound(ts, node, {reads, reassigned})) return true;

    if (isCopyable(ts, node)) return false;

    if (isCopyable(ts, node, {allowsFunctions: true})) return reads.length > 1;
    const isReadOnce =
      reads.length === 1 && reads.every(({isDeferred}) => !isDeferred);

    // A new object that runs nothing has no effect that order could change.
    if (!runsWhenEvaluated(ts, node)) return !isReadOnce;
    effectful.push(name);

    return !isReadOnce || reads.some(({isAfterEffect}) => isAfterEffect);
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
 * where its parameter does, the literal calls a parameter given a member read,
 * or an argument could mean something else where it is read, would be
 * evaluated a different number of times, or runs code and would be evaluated in
 * a different order.
 */
export const substitute = (
  ts: Ts,
  source: string,
  {
    bindings,
    literal,
    reassigned,
  }: {
    bindings: Bindings;
    literal: ObjectLiteralExpression;
    reassigned: ReadonlySet<string>;
  }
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
        isInFunction,
        name: node.text,
      });

      if (
        isWritten(ts, node) ||
        !fitsPosition(ts, node, binding.text) ||
        (isCalled(ts, node) && isMemberRead(ts, binding.node))
      ) {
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

    // After the children: a call runs once its arguments are evaluated. A
    // class is checked whole: its children are visited as if inside a function,
    // though its static fields and blocks, computed names and `extends` clause
    // run as it is built.
    const runs = ts.isClassLike(node) ? runsWhenEvaluated : runsCode;
    if (!isInFunction && runs(ts, node)) hasRunCode = true;
  };

  visit(literal, bindings, {isDeferred: false, isInFunction: false});

  return (
      unfit.length > 0 || isReevaluated(ts, bindings, {reassigned, references})
    ) ?
      undefined
    : applyEdits(source.slice(offset, literal.end), edits);
};
