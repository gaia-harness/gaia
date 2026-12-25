// Ky client detection for `classify-determinism.mjs`: whether a call in the
// source file is made on a Ky client. Also exports the value-wrapper test both
// files share. The caller passes in its own `typescript`, which it resolves
// through `require`, so this module imports none.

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

// Wrappers that leave a value the same value: they change an expression's type
// or grouping, or await it. `rootIdentifierName` in `classify-determinism.mjs`
// stops at them.
export const createValueWrapperTest = (ts) => (expr) =>
  ts.isAsExpression(expr) ||
  ts.isTypeAssertionExpression(expr) ||
  ts.isAwaitExpression(expr) ||
  ts.isSatisfiesExpression(expr) ||
  ts.isParenthesizedExpression(expr) ||
  ts.isNonNullExpression(expr);

// Returns a test for a callee made on a Ky client. A client is an expression
// that yields one: the bare name `ky`, whatever it is bound to, because a wrong
// strict label is the worse failure; the default import of 'ky' under any name;
// `<client>.create(...)`; `<client>.extend(...)`; a variable or parameter given a
// client at its declaration or by a later assignment; a call on a function in
// this file, not an object or class method, that returns a client; or an
// assignment, conditional, `??`, `||` or `&&` that can yield one. A client that
// reaches the file any other way, such as a property (`context.ky`) or an import
// from another module under another name, is not seen.
export const createKyCalleeTest = ({ts, sourceFile, sourceName}) => {
  const symbolOf = createSymbolResolver({ts, sourceFile, sourceName});
  const clients = new Set();
  // Functions that return a client.
  const factories = new Set();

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

  const isValueWrapper = createValueWrapperTest(ts);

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
    if (!ts.isCallExpression(expression)) return false;
    if (isFactory(expression.expression)) return true;
    return (
      ts.isPropertyAccessExpression(expression.expression) &&
      ['create', 'extend'].includes(expression.expression.name.text) &&
      isClient(expression.expression.expression)
    );
  };

  // A nested function's `return` is its own, not the enclosing function's.
  const returnsClient = (node) => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isReturnStatement(node)) {
      return !!node.expression && isClient(node.expression);
    }
    return !!ts.forEachChild(node, returnsClient);
  };

  const isFactory = (expression) => {
    if (isValueWrapper(expression)) return isFactory(expression.expression);
    if (ts.isIdentifier(expression)) {
      return factories.has(symbolOf(expression));
    }
    if (
      !ts.isArrowFunction(expression) &&
      !ts.isFunctionExpression(expression) &&
      !ts.isFunctionDeclaration(expression)
    ) {
      return false;
    }
    const {body} = expression;
    if (!body) return false;
    return ts.isBlock(body) ?
        !!ts.forEachChild(body, returnsClient)
      : isClient(body);
  };

  // An undeclared name has no symbol, and adding `undefined` would put every
  // other undeclared name in the set.
  const addSymbol = (set, identifier) => {
    const symbol = symbolOf(identifier);
    if (symbol) set.add(symbol);
  };

  const addClient = (identifier) => addSymbol(clients, identifier);

  const bind = (name, value) => {
    if (!value || !ts.isIdentifier(name)) return;
    if (isClient(value)) addClient(name);
    if (isFactory(value)) addSymbol(factories, name);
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
    } else if (ts.isFunctionDeclaration(node) && node.name && isFactory(node)) {
      addSymbol(factories, node.name);
    }

    ts.forEachChild(node, visit);
  };

  // Repeats until a pass adds nothing: a function may alias a client that is
  // assigned below it.
  let previousSize;
  do {
    previousSize = clients.size + factories.size;
    visit(sourceFile);
  } while (clients.size + factories.size > previousSize);

  return (callee) => isClient(calleeReceiver(callee));
};
