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
// that yields one: the name `ky` unless its declaration says otherwise (a
// parameter, or an annotated variable, whose type in this file names nothing
// from 'ky'), the default import of 'ky' under any name, `<client>.create(...)`,
// `<client>.extend(...)`, a variable or parameter given a client at its
// declaration or by a later assignment, or an assignment, conditional, `??`,
// `||` or `&&` that can yield one. A client that reaches the file any other way,
// such as an import from another module under another name, is not seen.
export const createKyCalleeTest = ({ts, sourceFile, sourceName}) => {
  const symbolOf = createSymbolResolver({ts, sourceFile, sourceName});
  const clients = new Set();
  // Every local name imported from 'ky', types included.
  const kyImports = new Set();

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

  // Whether a type annotation names an import from 'ky' or a client, following
  // this file's type aliases.
  const namesKyType = (typeNode, seen = new Set()) => {
    const scan = (node) => {
      if (ts.isTypeReferenceNode(node) || ts.isTypeQueryNode(node)) {
        let root = ts.isTypeReferenceNode(node) ? node.typeName : node.exprName;
        while (ts.isQualifiedName(root)) root = root.left;
        const symbol = symbolOf(root);
        if (kyImports.has(symbol) || clients.has(symbol)) return true;
        const alias = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
        if (alias && !seen.has(alias)) {
          seen.add(alias);
          if (scan(alias.type)) return true;
        }
      }
      return ts.forEachChild(node, scan);
    };
    return !!scan(typeNode);
  };

  // The members of an object type written or declared in this file.
  const membersOf = (typeNode, seen = new Set()) => {
    if (!typeNode) return [];
    if (ts.isTypeLiteralNode(typeNode)) return typeNode.members;
    if (!ts.isTypeReferenceNode(typeNode)) return [];
    const declaration = symbolOf(typeNode.typeName)?.declarations?.[0];
    if (!declaration || seen.has(declaration)) return [];
    seen.add(declaration);
    if (ts.isInterfaceDeclaration(declaration)) return declaration.members;
    return ts.isTypeAliasDeclaration(declaration)
      ? membersOf(declaration.type, seen)
      : [];
  };

  // A destructured name takes its type from the matching member.
  const declaredType = (declaration) => {
    if (!ts.isBindingElement(declaration)) return declaration.type;
    const key = (declaration.propertyName ?? declaration.name).text;
    return membersOf(declaredType(declaration.parent.parent)).find(
      (member) => member.name?.text === key,
    )?.type;
  };

  // A `ky` from a dynamic or namespace import, or a call other than a client's
  // `.create()` or `.extend()`, never reaches `clients`, so an unannotated one
  // counts by its name alone.
  const isClientName = (identifier) => {
    const symbol = symbolOf(identifier);
    if (symbol && clients.has(symbol)) return true;
    if (identifier.text !== 'ky') return false;
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return true;
    let root = declaration;
    while (ts.isBindingElement(root)) root = root.parent.parent;
    const saysOtherwise =
      ts.isParameter(root) || (ts.isVariableDeclaration(root) && !!root.type);
    if (!saysOtherwise) return true;
    const type = declaredType(declaration);
    return !!type && namesKyType(type);
  };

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
      const addImport = (name) => {
        const symbol = symbolOf(name);
        if (symbol) kyImports.add(symbol);
      };
      if (clause?.name) {
        addClient(clause.name);
        addImport(clause.name);
      }
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          if (element.propertyName?.text === 'default') addClient(element.name);
          addImport(element.name);
        }
      } else if (clause?.namedBindings) {
        addImport(clause.namedBindings.name);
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
