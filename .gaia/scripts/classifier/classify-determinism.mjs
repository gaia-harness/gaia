#!/usr/bin/env node
// Determinism classifier: label one touched source file STRICT (deterministic)
// or EMERGENT (clock-/entropy-/I-O-bound or tree-dependent), or a route test
// ROUTE. The label picks the worthiness judgment arm and evidence.
//
// Path scopes the candidate set; content decides. A file classifies STRICT only
// when ALL of conditions 1-4 hold. Failing any of 2-4 -> EMERGENT regardless of
// path. The bias is deliberate: err EMERGENT. A missed strict costs only a weaker
// judgment arm in the worthiness review; judging non-deterministic code as strict produces theater.
// Over-strict is the worse failure.
//
// The rule, the versioned DOM-API allowlist, and the file-granularity limitation
// are documented in `wiki/decisions/Determinism Classifier.md`.
//
// Invocation:
//   node .gaia/scripts/classifier/classify-determinism.mjs <repo-relative-source-path>
//   ... --stdin   (read source bytes from stdin; the path arg still names the
//                  file identity for path scoping and .ts-vs-.tsx script kind)
//
// Output (stdout): one JSON object,
//   {"file":"...","classification":"strict"|"emergent"|"route","reasons":[...]}
// Exit 0 on success. Exit non-zero with a one-line stderr message on a missing
// argument, a missing `typescript`, an unreadable file, or a parse failure, so
// the bash callers can apply their own fail-open policy.
//
// Exit codes: 2 usage, 3 `typescript` unresolvable, 4 to 6 read and parse
// failures, 7 the package registry or a descriptor is unusable or cannot be
// read (no bash or jq). Exit 7 prints
// `{"error": <message>}` on stdout and is the one failure a caller must NOT
// treat as fail-open: the strict-candidate globs come from the package
// descriptor, so without them no file can be classified and a
// gate that fell back to "emergent" would stop gating anything.
//
// The registry is read from the process working directory, which every caller
// sets to the acting tree's root before invoking this script. It is read
// through the hooks' bash reader, `.claude/hooks/lib/gaia-packages.sh`, so the
// classifier carries no registry reader of its own; every caller already
// needs bash and jq.

import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const useStdin = args.includes('--stdin');
const filePath = args.find((a) => !a.startsWith('--'));

if (!filePath) {
  process.stderr.write(
    'classify-determinism: missing <repo-relative-source-path> argument\n',
  );
  process.exit(2);
}

// The strict-candidate globs come from the package descriptor, never from a
// literal prefix, so the classifier follows the app wherever the registry puts
// it. A descriptor failure is exit 7, distinct from every other exit here.
// The bash program prints one JSON object: `{ere, globs}` for the
// strict-candidate key, or `{error}` carrying the reader's load error.
const PACKAGES_PROGRAM = `. "$1" || exit 8
if gaia_packages_load "$2"; then
  gaia_package_globs strictCandidates | jq -R . |
    jq -cs --arg ere "$(gaia_package_globs_ere strictCandidates)" '{ere: $ere, globs: .}'
else
  jq -cn --arg error "$GAIA_PACKAGES_ERROR" '{error: $error}'
fi`;
const packagesLibrary = fileURLToPath(
  new URL('../../../.claude/hooks/lib/gaia-packages.sh', import.meta.url),
);
const loaded = spawnSync(
  'bash',
  ['-c', PACKAGES_PROGRAM, 'classify-determinism', packagesLibrary, process.cwd()],
  {encoding: 'utf8'},
);
let packages = {};
try {
  packages = JSON.parse(loaded.stdout ?? '');
} catch {
  // An empty or partial answer (no bash, no jq, no library) falls through to
  // the generic message below.
}
if (loaded.status !== 0 || typeof packages.ere !== 'string') {
  const message =
    typeof packages.error === 'string'
      ? packages.error
      : `gaia-packages: the package registry could not be read through ${packagesLibrary}. Next step: confirm bash and jq are on PATH and the library is present, then retry.`;
  // Exit from the write callback, not right after the write: a pipe-backed
  // stdout is asynchronous on macOS (see the stdout-exit idiom at the tail).
  // The never-settling await parks the rest of the script until it fires.
  process.stdout.write(`${JSON.stringify({error: message})}\n`, () =>
    process.exit(7),
  );
  await new Promise(() => {});
}
const strictCandidateGlobs = packages.globs;
// An empty ERE means no package is registered; `new RegExp('')` would match
// every path, so it compiles to no pattern at all.
const strictCandidatePatterns =
  packages.ere === '' ? [] : [new RegExp(packages.ere)];

let ts;
try {
  ts = require('typescript');
} catch {
  process.stderr.write(
    'classify-determinism: cannot resolve "typescript" from node_modules\n',
  );
  process.exit(3);
}

let source;
try {
  source = useStdin ? readFileSync(0, 'utf8') : readFileSync(filePath, 'utf8');
} catch (err) {
  process.stderr.write(
    `classify-determinism: cannot read ${filePath}: ${err.message}\n`,
  );
  process.exit(4);
}

// A fixed name, never `filePath`: a program silently drops a root file whose
// extension it does not support, such as `.js`, or whose path is not normalized.
const [sourceName, scriptKind] = /\.tsx$/i.test(filePath)
  ? ['source.tsx', ts.ScriptKind.TSX]
  : ['source.ts', ts.ScriptKind.TS];

let sourceFile;
try {
  sourceFile = ts.createSourceFile(
    sourceName,
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    scriptKind,
  );
} catch (err) {
  process.stderr.write(
    `classify-determinism: parse failed for ${filePath}: ${err.message}\n`,
  );
  process.exit(5);
}

// createSourceFile is lenient and records syntactic diagnostics rather than
// throwing. A genuinely broken file must fail the helper so the caller can fall
// back to its own fail-open policy.
const diagnostics = sourceFile.parseDiagnostics ?? [];
if (diagnostics.length > 0) {
  const first = diagnostics[0];
  const message = ts.flattenDiagnosticMessageText(first.messageText, '\n');
  process.stderr.write(
    `classify-determinism: syntax error in ${filePath}: ${message}\n`,
  );
  process.exit(6);
}

// --- Versioned DOM-API allowlist (condition 3) --------------------------------
//
// The strict/emergent split for DOM APIs is an enumerable allowlist, not an
// inferable property. matchMedia and timers (deterministic behind fake timers)
// are STRICT; layout / observer / router-runtime APIs are EMERGENT. In a hook
// file, an unlisted method called on one of the DOM_HOST_GLOBALS classifies
// EMERGENT until the allowlist is updated; an unlisted bare call, or one on any
// other receiver, is not flagged. The version marker bumps whenever an entry is
// added or moved between buckets, so a consumer can pin against a known
// allowlist.
const DOM_ALLOWLIST_VERSION = 1;

// Member-call names (obj.foo()) and bare global identifiers treated as
// deterministic when called from a hook. matchMedia is the canonical discrete
// DOM API; timer scheduling is deterministic under fake timers.
const DOM_STRICT_NAMES = new Set([
  'matchMedia',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
]);

// DOM APIs known to depend on layout or live observation; always EMERGENT.
const DOM_LAYOUT_NAMES = new Set([
  'getBoundingClientRect',
  'getClientRects',
  'ResizeObserver',
  'IntersectionObserver',
  'MutationObserver',
]);

// react-router runtime hooks; reading them makes a hook depend on the router
// tree, so the hook is EMERGENT.
const ROUTER_RUNTIME_HOOKS = new Set([
  'useFetcher',
  'useFetchers',
  'useRouteLoaderData',
  'useLoaderData',
  'useActionData',
  'useNavigate',
  'useNavigation',
  'useLocation',
  'useParams',
  'useSearchParams',
  'useMatches',
  'useSubmit',
  'useRevalidator',
]);

const reasons = [];

const addReason = (reason) => {
  if (!reasons.includes(reason)) {
    reasons.push(reason);
  }
};

// --- Condition 1: path scoping + hook/non-hook discriminator ------------------

const STORY_FILE_PATTERN = /\.stories\.tsx?$/;
// A route-surface contract test lives under app/route-tests/<route>/tests/. It
// is `route`: owed the worthiness review on both axes.
const ROUTE_TEST_PATTERN = /(^|\/)app\/route-tests\/.+\/tests\/[^/]+\.test\.ts$/;

const inCandidatePath = () =>
  strictCandidatePatterns.some((pattern) => pattern.test(filePath));

// A file is a hook when it exports a `use*` symbol. Detected from the source
// AST: an exported declaration (function / variable / class) whose name starts
// with `use` followed by an uppercase letter, or a `use*` name in an export
// clause / default export.
const isUseName = (name) => /^use[A-Z0-9]/.test(name);

const exportsHook = () => {
  let found = false;

  const hasExportModifier = (node) =>
    (ts.getCombinedModifierFlags?.(node) ?? 0) & ts.ModifierFlags.Export ||
    (node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  const visit = (node) => {
    if (found) return;

    if (ts.isFunctionDeclaration(node) && node.name && hasExportModifier(node)) {
      if (isUseName(node.name.text)) found = true;
    } else if (ts.isClassDeclaration(node) && node.name && hasExportModifier(node)) {
      if (isUseName(node.name.text)) found = true;
    } else if (ts.isVariableStatement(node) && hasExportModifier(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && isUseName(decl.name.text)) {
          found = true;
        }
      }
    } else if (ts.isExportDeclaration(node) && node.exportClause) {
      if (ts.isNamedExports(node.exportClause)) {
        for (const el of node.exportClause.elements) {
          if (isUseName(el.name.text)) found = true;
        }
      }
    } else if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) {
      if (isUseName(node.expression.text)) found = true;
    }

    if (!found) ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
};

// --- Shared AST helpers -------------------------------------------------------

// The leftmost identifier of a property-access chain: a.b.c -> a.
const rootIdentifierName = (expr) => {
  let cur = expr;
  while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
    cur = cur.expression;
  }
  return ts.isIdentifier(cur) ? cur.text : null;
};

// Wrappers that change an expression's type or grouping, never its value. Only
// the Ky lookup sees through them: condition 3's root walk stops at them.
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

// The trailing member name of a property-access chain: a.b.c -> "c".
const memberName = (expr) =>
  ts.isPropertyAccessExpression(expr) ? expr.name.text : null;

// --- Condition 2: module-reachable non-determinism ----------------------------
//
// Reachable sites are NOT limited to the module top level. They include
// module-top-level statements, default-parameter initializers, and class-field
// initializers, each evaluated per call/instantiation when no argument is
// supplied, so each is as clock-/entropy-dependent as a top-level statement.
// The whole file is scanned for the non-determinism sources; a hit anywhere
// fails condition 2.

const checkNonDeterminism = () => {
  let failed = false;

  const flag = (reason) => {
    failed = true;
    addReason(reason);
  };

  const visit = (node) => {
    // `new Date()` with no argument is clock-dependent. `new Date(x)` is not.
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Date' &&
      (node.arguments === undefined || node.arguments.length === 0)
    ) {
      flag('module-reachable new Date() (clock-dependent)');
    }

    if (ts.isCallExpression(node)) {
      const member = memberName(node.expression);
      const root = ts.isPropertyAccessExpression(node.expression)
        ? rootIdentifierName(node.expression)
        : null;

      // Date.now()
      if (root === 'Date' && member === 'now') {
        flag('module-reachable Date.now() (clock-dependent)');
      }
      // Math.random()
      if (root === 'Math' && member === 'random') {
        flag('module-reachable Math.random() (entropy-dependent)');
      }
    }

    // Any reference to the `crypto` global (crypto.randomUUID, crypto.subtle, ...).
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'crypto'
    ) {
      flag('module-reachable crypto usage (entropy-dependent)');
    }

    // Top-level await: an AwaitExpression whose nearest function/method ancestor
    // does not exist (i.e. it sits at module scope or a module-scope initializer).
    if (ts.isAwaitExpression(node) && !insideFunction(node)) {
      flag('top-level await (I/O-bound at module load)');
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return !failed;
};

// True when `node` has a function-like ancestor (arrow, function, method,
// constructor, accessor). A class-field initializer outside a constructor or
// method has no function-like ancestor, so it reads as module scope; a
// default-parameter initializer sits under its function and does not.
const insideFunction = (node) => {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur) ||
      ts.isFunctionExpression(cur) ||
      ts.isArrowFunction(cur) ||
      ts.isMethodDeclaration(cur) ||
      ts.isConstructorDeclaration(cur) ||
      ts.isGetAccessorDeclaration(cur) ||
      ts.isSetAccessorDeclaration(cur)
    ) {
      // A default-parameter initializer is a child of a Parameter that is a
      // child of the function; the await would sit in the function's body, not
      // its signature, so being inside the function counts as a real body await.
      return true;
    }
    cur = cur.parent;
  }
  return false;
};

// --- Condition 3: hook call-surface rule (use* files only) --------------------

const checkHookSurface = () => {
  let emergent = false;

  const flag = (reason) => {
    emergent = true;
    addReason(reason);
  };

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      // Bare identifier call: useNavigate(), matchMedia().
      if (ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        if (ROUTER_RUNTIME_HOOKS.has(name)) {
          flag(`hook reads react-router runtime hook ${name}()`);
        } else if (DOM_LAYOUT_NAMES.has(name)) {
          flag(`hook constructs DOM-layout/observer API ${name}`);
        }
      }

      // Member call: el.getBoundingClientRect(), navigator.getBattery(),
      // globalThis.matchMedia().
      const member = memberName(node.expression);
      if (member) {
        if (DOM_LAYOUT_NAMES.has(member)) {
          flag(`hook calls DOM-layout API ${member}()`);
        } else if (isDomApiCandidate(node.expression) && !isDomStrict(member)) {
          flag(
            `hook calls DOM API ${member}() not in DOM allowlist v${DOM_ALLOWLIST_VERSION} -> unknown DOM API`,
          );
        }
      }
    }

    // `new ResizeObserver(...)` etc.
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      DOM_LAYOUT_NAMES.has(node.expression.text)
    ) {
      flag(`hook constructs DOM observer ${node.expression.text}`);
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return !emergent;
};

// A member call is a DOM-API candidate when its receiver root is a recognized
// DOM/browser host: one of the DOM_HOST_GLOBALS below. For anything we
// cannot resolve we only flag NAMED layout APIs (handled above) and otherwise
// stay silent, so a domain method call (e.g. `result.map`) is not mistaken for
// a DOM API.
const DOM_HOST_GLOBALS = new Set([
  'navigator',
  'document',
  'window',
  'globalThis',
  'screen',
]);

const isDomApiCandidate = (propAccess) => {
  if (!ts.isPropertyAccessExpression(propAccess)) return false;
  const root = rootIdentifierName(propAccess);
  return root !== null && DOM_HOST_GLOBALS.has(root);
};

const isDomStrict = (name) => DOM_STRICT_NAMES.has(name);

// Resolves an identifier in this file to the declaration it names, so a local
// that shares a module variable's name stays separate from it.
const createSymbolResolver = () => {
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

const ASSIGNMENT_OPERATORS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
]);

const FALLBACK_OPERATORS = new Set([
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarToken,
]);

// Returns a test for an expression that yields a Ky client: the name `ky` unless
// its declaration says otherwise (a parameter, or an annotated variable, whose
// type in this file names nothing from 'ky'), the default import of 'ky' under
// any name, `<client>.create(...)`, `<client>.extend(...)`, a variable or
// parameter given a client at its declaration or by a later assignment, or an
// assignment, conditional, `??`, `||` or `&&` that can yield one. A client that
// reaches the file any other way, such as an import from another module under
// another name, is not seen.
const createKyClientTest = () => {
  const symbolOf = createSymbolResolver();
  const clients = new Set();
  // Every local name imported from 'ky', types included.
  const kyImports = new Set();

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
      FALLBACK_OPERATORS.has(expression.operatorToken.kind)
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
      ASSIGNMENT_OPERATORS.has(expression.operatorToken.kind)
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
      ASSIGNMENT_OPERATORS.has(node.operatorToken.kind)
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

  return isClient;
};

// --- Condition 4: no public async I/O export ----------------------------------
//
// An async function or arrow with `export` on its own declaration, other than a
// hook, whose body reaches a real I/O primitive: fetch, a Ky client call, or a
// bare setTimeout call (any one in the body counts as a sleep that models
// elapsed time). The setTimeout reconciling principle: STRICT when timing is the
// unit under test and fake timers make it deterministic; EMERGENT when it models
// real elapsed I/O, which a public async sleep export does.

const checkAsyncIoExport = () => {
  const isKyClient = createKyClientTest();
  let emergent = false;

  const flag = (reason) => {
    emergent = true;
    addReason(reason);
  };

  const hasExportModifier = (node) =>
    (node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  // Walk an exported async function-like body for I/O primitives.
  const bodyReachesIo = (fnNode) => {
    let io = false;
    const scan = (n) => {
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        if (ts.isIdentifier(callee)) {
          if (callee.text === 'fetch') io = 'fetch';
          if (callee.text === 'setTimeout') io = 'setTimeout-as-sleep';
        }
        if (isKyClient(calleeReceiver(callee))) io = 'ky';
      }
      ts.forEachChild(n, scan);
    };
    if (fnNode.body) scan(fnNode.body);
    return io;
  };

  const isAsyncFn = (node) =>
    (node.modifiers ?? []).some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);

  // Condition 3 judges a hook export by its call surface, timers allowed.
  const isHookName = (name) =>
    name !== undefined && ts.isIdentifier(name) && isUseName(name.text);

  const visit = (node) => {
    if (
      ts.isFunctionDeclaration(node) &&
      isAsyncFn(node) &&
      hasExportModifier(node) &&
      !isHookName(node.name)
    ) {
      const io = bodyReachesIo(node);
      if (io) flag(`public async export wraps real I/O (${io})`);
    }

    // export const f = async (...) => {...}
    if (
      ts.isVariableStatement(node) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      for (const decl of node.declarationList.declarations) {
        const init = decl.initializer;
        if (
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
          isAsyncFn(init) &&
          !isHookName(decl.name)
        ) {
          const io = bodyReachesIo(init);
          if (io) flag(`public async export wraps real I/O (${io})`);
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return !emergent;
};

// --- Classify -----------------------------------------------------------------

// Returns the classification rather than emitting it, so the single stdout
// write happens once at the tail. Each arm's checks run for their addReason
// side effects, so `reasons` is only complete once this returns.
const classify = () => {
  // A route test is neither strict nor emergent, so it carries its own label.
  if (ROUTE_TEST_PATTERN.test(filePath)) {
    addReason('route test: a test under app/route-tests/<route>/tests/ is owed the worthiness review on both axes');
    return 'route';
  }

  // A story file is a rendered, browser-bound test whatever its path: it is
  // emergent before path scoping and before any AST check, so a story under a
  // strict-candidate folder never reads as strict.
  if (STORY_FILE_PATTERN.test(filePath)) {
    addReason('story file: a *.stories.tsx is emergent regardless of path');
    return 'emergent';
  }

  if (!inCandidatePath()) {
    addReason(`path not in ${strictCandidateGlobs.join(', ')}`);
    return 'emergent';
  }

  // Conditions 2 and 4 apply to every candidate file, condition 3 to hook files
  // only. Each runs whatever the others return, so `reasons` is complete.
  const cond2 = checkNonDeterminism();
  const cond3 = !exportsHook() || checkHookSurface();
  const cond4 = checkAsyncIoExport();

  return cond2 && cond3 && cond4 ? 'strict' : 'emergent';
};

const classification = classify();

// The shared .gaia/scripts stdout-exit idiom: guard, write, set exitCode,
// never process.exit() after a stdout write. A pipe-backed stdout is
// asynchronous on macOS, so exiting discards whatever has not cleared the 64KB
// buffer while still reporting success. The one line below is far under that,
// so the shape is here for uniformity rather than a live truncation. The
// listener turns an early-closing reader into a clean exit instead of an
// unhandled EPIPE; exiting inside it is safe because the pipe is already gone.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
  throw err;
});

process.stdout.write(
  JSON.stringify({file: filePath, classification, reasons}) + '\n',
);
process.exitCode = 0;
