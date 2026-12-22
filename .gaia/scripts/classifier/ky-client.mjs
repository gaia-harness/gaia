// Ky client detection for `classify-determinism.mjs`: whether a call in the
// source file is made on a Ky client. The caller passes in its own `typescript`,
// which it resolves through `require`, so this module imports none.

// Resolves an identifier in this file to the declaration it names, so a local
// that shares a module variable's name stays separate from it.
const createSymbolResolver = ({ts, sourceFile, sourceName}) => {
  const host = {
    fileExists: (name) => name === sourceName,
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => '',
    getDefaultLibFileName: () => 'lib.d.ts',
    getNewLine: () => '\n',
    getSourceFile: (name) => (name === sourceName ? sourceFile : undefined),
    readFile: () => undefined,
    useCaseSensitiveFileNames: () => true,
    writeFile: () => {},
  };
  const options = {noLib: true, noResolve: true, types: []};
  const checker = ts.createProgram([sourceName], options, host).getTypeChecker();
  return (identifier) => checker.getSymbolAtLocation(identifier);
};

// Returns a test for a callee made on a Ky client. A client is an expression
// that yields one: the bare name `ky`, whatever it is bound to, because a wrong
// strict label is the worse failure; the default import of 'ky' under any name;
// `<client>.create(...)`; `<client>.extend(...)`; a variable or parameter given a
// client at its declaration or by a later assignment; or an assignment,
// conditional, `??`, `||` or `&&` that can yield one. A client that reaches the
// file any other way, such as a property (`context.ky`) or an import from another
// module under another name, is not seen.
export const createKyCalleeTest = ({ts, sourceFile, sourceName}) => {
  const symbolOf = createSymbolResolver({ts, sourceFile, sourceName});
  const clients = new Set();

  const assignmentOperators = new Set([
    ts.SyntaxKind.EqualsToken,
    ts.SyntaxKind.QuestionQuestionEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ]);

  const fallbackOperators = new Set([
    ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.BarBarToken,
  ]);

  // Wrappers that change an expression's type or grouping, never its value. Only
  // the Ky lookup sees through them: `rootIdentifierName` in
  // `classify-determinism.mjs` stops at them.
  const isValueWrapper = (expr) =>
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isParenthesizedExpression(expr) ||
    ts.isNonNullExpression(expr);

  // The expression a Ky call is made on: (api as X).get -> api.
  const calleeReceiver = (expr) => {
    let cur = expr;
    while (
      ts.isPropertyAccessExpression(cur) ||
      ts.isElementAccessExpression(cur) ||
      isValueWrapper(cur)
    ) {
      cur = cur.expression;
    }
    return cur;
  };

  const isClientName = (identifier) =>
    identifier.text === 'ky' || clients.has(symbolOf(identifier));

  const isClient = (expression) => {
    if (isValueWrapper(expression)) return isClient(expression.expression);
    if (ts.isIdentifier(expression)) return isClientName(expression);
    if (ts.isConditionalExpression(expression)) {
      return isClient(expression.whenTrue) || isClient(expression.whenFalse);
    }
    if (
      ts.isBinaryExpression(expression) &&
      fallbackOperators.has(expression.operatorToken.kind)
    ) {
      return isClient(expression.left) || isClient(expression.right);
    }
    // `&&` yields its left side only when that side is falsy, never a client.
    if (
      ts.isBinaryExpression(expression) &&
      expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      return isClient(expression.right);
    }
    if (
      ts.isBinaryExpression(expression) &&
      assignmentOperators.has(expression.operatorToken.kind)
    ) {
      return isClient(expression.left) || isClient(expression.right);
    }
    return (
      ts.isCallExpression(expression) &&
      ts.isPropertyAccessExpression(expression.expression) &&
      ['create', 'extend'].includes(expression.expression.name.text) &&
      isClient(expression.expression.expression)
    );
  };

  // An undeclared name has no symbol, and adding `undefined` would make every
  // other undeclared name a client.
  const addClient = (identifier) => {
    const symbol = symbolOf(identifier);
    if (symbol) clients.add(symbol);
  };

  const bind = (name, value) => {
    if (value && ts.isIdentifier(name) && isClient(value)) addClient(name);
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.text === 'ky') {
      const clause = node.importClause;
      if (clause?.name) addClient(clause.name);
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          if (element.propertyName?.text === 'default') addClient(element.name);
        }
      }
    } else if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node)
    ) {
      bind(node.name, node.initializer);
    } else if (
      ts.isBinaryExpression(node) &&
      assignmentOperators.has(node.operatorToken.kind)
    ) {
      bind(node.left, node.right);
    }

    ts.forEachChild(node, visit);
  };

  // Repeats until a pass adds nothing: a function may alias a client that is
  // assigned below it.
  let previousSize;
  do {
    previousSize = clients.size;
    visit(sourceFile);
  } while (clients.size > previousSize);

  return (callee) => isClient(calleeReceiver(callee));
};
