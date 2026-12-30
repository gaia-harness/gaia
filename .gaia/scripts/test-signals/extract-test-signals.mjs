#!/usr/bin/env node
// Extract per-test (fullName, content signal) pairs from a vitest/jest test
// file: the one test-identity extractor the worthiness ledger and presence
// gate share.
//
// A test is identified by (file, fullName, signal). The signal changes
// whenever the test body changes, so a verdict or observation recorded
// against an earlier body no longer matches. vitest's --reporter=json emits
// location: null for every assertion, so the signal cannot come from the
// reporter. It is derived here, from the test file source.
//
// Invocation:
//   node .gaia/scripts/test-signals/extract-test-signals.mjs <repo-relative-test-path>
//   ... --stdin   (read source bytes from stdin instead of disk)
//   ... --report-unmatchable   (also emit
//       {"unmatchable":true,"firstLine":N,"fullName":"...","signal":"sha256:..."}
//       for a test whose own or an enclosing describe title is not a literal, or
//       whose `.each`/`.for` title has no literal text to match rows by; its own
//       title stands in fullName as the source spells it)
//
// Output (stdout): one JSON object per discovered test(...)/it(...) call,
// newline-delimited:
//   {"fullName":"...","signal":"sha256:...","kind":"runtime"|"type-only",
//    "firstLine":N,"ranges":[[start,end],...]}
// firstLine and ranges are 1-based inclusive lines of the regions the signal
// hashes, comments above a region excluded; a story entry lists several.
// A test under a .each/.for table is named by its templates and adds "rowPattern"
// (./row-pattern.mjs) for the capture hook; each enclosing describe table is
// hashed too, listed in ranges after the test's own call, which stays first.
//
// Story mode: a path ending `.stories.tsx` or `.stories.ts` is read as a CSF4
// story file; its fullName and signal rules and refusal list live in the
// header of ./extract-story-signals.mjs.
//
// Bats mode: a path ending `.bats` goes to runBatsSignalsCli in
// ./extract-bats-signals.mjs (its header owns the fullName and signal rules)
// before "typescript" is resolved, so a bats file needs no TypeScript. Exit 6
// there is an unterminated `@test` block, or an `@test` line the pattern misses.
//
// Exit codes (each failure writes one stderr line and nothing to stdout):
//   0  success, including zero tests or stories found (emits nothing)
//   2  missing path argument
//   3  cannot resolve "typescript", or the one resolved has no parser API
//   4  cannot read the file
//   5  parser threw
//   6  syntax error in the file
//   7  story mode only: a story shape the extractor cannot resolve, or a file
//      in no story format; stderr is (fail closed: never silently dropped)
//      `extract-test-signals: unsupported story shape in <path>: <ExportName>: <reason>`
//   8  story mode only: a CSF2 or CSF3 story file; stderr is
//      `extract-test-signals: <path> is an old-format story file; migrate it with: .gaia/cli/gaia migrate-csf4`
//
// fullName: the titles of all enclosing describe(...) blocks (outermost
// first) plus the test's own title, single-space-joined. Matches vitest's
// fullName: top-level test('foo') -> "foo"; describe('a', describe('b',
// test('c'))) -> "a b c".
//
// signal: "sha256:" + lowercase-hex sha256 of the NORMALIZED, COMMENT-FREE
// content of the whole test call expression (from the test/it identifier
// through the matching close paren). Comment spans are collected as lexical
// comment ranges at parsed token boundaries; every range overlapping a
// JsxText node is discarded BEFORE the ranges are deduplicated and merged;
// each surviving span is replaced by a single space. Normalization then trims
// leading/trailing whitespace and collapses every internal run of whitespace
// to a single space. Stable under pure reformatting and under a comment
// reword; any change to what the test executes still rotates it. The
// guarantee covers a comment's TEXT: deleting a comment that sits with no
// adjacent whitespace on either side leaves the separating space behind and does
// rotate the signal, the accepted price of never fusing the two tokens the
// comment sat between.
//
// kind: "type-only" when the test's assertions are all type-level (an
// expectTypeOf(...)/assertType(...) call, or a `@ts-expect-error` proof
// directive) AND it carries no runtime assertion (expect(...)/assert(...));
// "runtime" otherwise. A type-only test has no runtime failure mode; its
// correctness is the `tsc` Quality Gate step's, and no gate acts on kind. The
// predicate requires a positive type-level signal and defaults to "runtime"
// (enforce) when unsure, so a no-assertion test is never silently exempted.
// kind reads the RAW span, comments included, so a directive comment is
// visible to kind and invisible to signal. Identity and kind deliberately
// derive from different byte sets; that is an accepted limit, not an
// oversight.

import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {
  extractStorySignals,
  StoryFileRefusal,
} from './extract-story-signals.mjs';
import {runBatsSignalsCli} from './extract-bats-signals.mjs';
import {rowPatternFor} from './row-pattern.mjs';

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const useStdin = args.includes('--stdin');
const reportUnmatchable = args.includes('--report-unmatchable');
const filePath = args.find((a) => !a.startsWith('--'));

if (!filePath) {
  process.stderr.write(
    'extract-test-signals: missing <repo-relative-test-path> argument\n',
  );
  process.exit(2);
}

if (/\.bats$/.test(filePath)) {
  runBatsSignalsCli(filePath, useStdin);
}

let ts;
try {
  ts = require('typescript');
} catch {
  process.stderr.write(
    'extract-test-signals: cannot resolve "typescript" from node_modules\n',
  );
  process.exit(3);
}
if (typeof ts.createSourceFile !== 'function') {
  process.stderr.write(
    `extract-test-signals: "typescript" ${ts.version} has no parser API; the 6.0 line is needed\n`,
  );
  process.exit(3);
}

let source;
try {
  if (useStdin) {
    source = readFileSync(0, 'utf8');
  } else {
    source = readFileSync(filePath, 'utf8');
  }
} catch (err) {
  process.stderr.write(
    `extract-test-signals: cannot read ${filePath}: ${err.message}\n`,
  );
  process.exit(4);
}

const scriptKind = /\.tsx$/i.test(filePath)
  ? ts.ScriptKind.TSX
  : ts.ScriptKind.TS;

let sourceFile;
try {
  sourceFile = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ true,
    scriptKind,
  );
} catch (err) {
  process.stderr.write(
    `extract-test-signals: parse failed for ${filePath}: ${err.message}\n`,
  );
  process.exit(5);
}

// createSourceFile is lenient and records syntactic diagnostics rather than
// throwing. A genuinely broken file must fail the helper so the caller can
// fall back: the worthiness selection skips a file that does not parse, and
// append-worthiness.mjs refuses by name.
const diagnostics = sourceFile.parseDiagnostics ?? [];
if (diagnostics.length > 0) {
  const first = diagnostics[0];
  const message = ts.flattenDiagnosticMessageText(first.messageText, '\n');
  process.stderr.write(
    `extract-test-signals: syntax error in ${filePath}: ${message}\n`,
  );
  process.exit(6);
}

// Resolve a call-expression callee to its bare identifier name, ignoring
// chained modifiers (test.each(...)(...), test.each`...`(...),
// it.concurrent(...), describe.skip). Returns the base name: 'test', 'it',
// 'describe', or null.
function baseCalleeName(node) {
  let expr = node.expression;
  // Unwrap a call-of-a-call (test.each(table)('name', fn)) and a
  // tagged-template modifier call (test.each`...`('name', fn)).
  for (;;) {
    if (ts.isCallExpression(expr)) {
      expr = expr.expression;
    } else if (ts.isTaggedTemplateExpression(expr)) {
      expr = expr.tag;
    } else {
      break;
    }
  }
  // Walk down a property-access chain to its leftmost identifier.
  while (ts.isPropertyAccessExpression(expr)) {
    expr = expr.expression;
  }
  if (ts.isIdentifier(expr)) {
    return expr.text;
  }
  return null;
}

// vitest chainable modifiers that interpolate the row into the title at
// runtime ($prop / printf tokens): `.each` and `.for`. Both make the declared
// title argument a template rather than the recorded fullName.
const TITLE_EXPANDING_MODIFIERS = new Set(['each', 'for']);

// True when any property name along the call's callee chain is in
// propertyNames: test.each(table)(...), test.describe.serial(...), and the
// tagged-template spelling (test.each`...`(...)) wherever baseCalleeName can
// see it. Mirrors baseCalleeName's own call-of-a-call / tagged-template /
// property-access walk, checking each property name along the way instead of
// only the root.
function calleeChainHasProperty(node, propertyNames) {
  let expr = node.expression;
  for (;;) {
    if (ts.isCallExpression(expr)) {
      expr = expr.expression;
    } else if (ts.isTaggedTemplateExpression(expr)) {
      expr = expr.tag;
    } else {
      break;
    }
  }
  while (ts.isPropertyAccessExpression(expr)) {
    if (propertyNames.has(expr.name.text)) {
      return true;
    }
    expr = expr.expression;
  }
  return false;
}

// The first string-literal/template title argument of a test/describe call.
// Returns the literal text, or null when the title is dynamic (template with
// substitutions, an identifier, etc.); a dynamic title cannot be matched to a
// recorded fullName, so we skip it. A `.each`/`.for` title is returned as the
// declared template; the caller decides what a row-expanding call records.
function titleOf(node) {
  const arg = node.arguments[0];
  if (!arg) {
    return null;
  }
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
    return arg.text;
  }
  return null;
}

const TEST_NAMES = new Set(['test', 'it']);
const DESCRIBE_NAMES = new Set(['describe', 'suite']);
// Playwright spells a describe block as a property of `test`
// (test.describe(...), test.describe.serial(...)), so its root name alone
// reads as a test. test.describe.configure({...}) lands here too; its options
// object is not a literal title, so it records nothing and only its own
// arguments are marked unmatchable.
const DESCRIBE_PROPERTY = new Set(['describe']);

// 'test', 'describe', or null for a call that is neither.
function blockKindOf(node) {
  const name = baseCalleeName(node);
  if (DESCRIBE_NAMES.has(name)) {
    return 'describe';
  }
  if (TEST_NAMES.has(name)) {
    return calleeChainHasProperty(node, DESCRIBE_PROPERTY) ? 'describe' : 'test';
  }
  return null;
}

// Runtime assertions give a test a runtime failure mode. Type-level
// proofs do not: they are evaluated by tsc, never by the test runner.
const RUNTIME_ASSERTION_NAMES = new Set(['expect', 'assert']);
const TYPE_ASSERTION_NAMES = new Set(['expectTypeOf', 'assertType']);

// A `@ts-expect-error` directive is itself a type-level proof: the build fails
// if the next line does NOT error. Matched only when anchored to a comment
// opener on the same line, so a string literal that merely contains the token
// is not a false signal. `@ts-ignore` is blanket suppression, not a proof, so
// it is deliberately NOT treated as a type-only signal.
const TS_EXPECT_ERROR_DIRECTIVE = /(?:\/\/|\/\*)[^\n]*@ts-expect-error\b/;

// Walk to the leaf tokens. forEachChild skips tokens entirely, so comment
// trivia can only be reached through getChildren.
function forEachLeafToken(node, cb) {
  const children = node.getChildren(sourceFile);
  if (children.length === 0) {
    cb(node);
    return;
  }
  for (const child of children) {
    forEachLeafToken(child, cb);
  }
}

// Comment spans excluded from the hashed content, sorted and non-overlapping.
//
// The ranges are read at parser-supplied token boundaries, which is what makes
// a doubled forward slash inside a string, template, or regular-expression
// literal unreachable: between two tokens there is only trivia. A free-running
// ts.createScanner loop over the file text does not have that property, it
// reports the tail of a template literal as a line comment and would delete
// live code from the hashed content.
//
// The JsxText discard MUST run before the merge. In <div>// alpha</div>, the
// `>` token's trailing range runs to end of line, so it swallows the JSX text,
// the closing tag, and any genuine {/* … */} comment on the same line, and it
// strictly CONTAINS that comment's own range. Merging first fuses the range
// that must be dropped with the range that must be kept, and the drop then
// takes both, leaving the JSX comment's text inside the signal.
function collectCommentSpans() {
  const raw = [];
  forEachLeafToken(sourceFile, (token) => {
    const leading = ts.getLeadingCommentRanges(source, token.getFullStart());
    const trailing = ts.getTrailingCommentRanges(source, token.getEnd());
    for (const range of leading ?? []) {
      raw.push([range.pos, range.end]);
    }
    for (const range of trailing ?? []) {
      raw.push([range.pos, range.end]);
    }
  });

  const jsxTextSpans = [];
  const collectJsxText = (node) => {
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxTextSpans.push([node.pos, node.end]);
    }
    ts.forEachChild(node, collectJsxText);
  };
  ts.forEachChild(sourceFile, collectJsxText);

  const kept = raw.filter(
    ([a, b]) => !jsxTextSpans.some(([x, y]) => a < y && x < b),
  );

  // The same block comment arrives twice: once as one token's trailing range,
  // once as the next token's leading range.
  kept.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const merged = [];
  for (const [a, b] of kept) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) {
      if (b > last[1]) {
        last[1] = b;
      }
    } else {
      merged.push([a, b]);
    }
  }
  return merged;
}

const commentSpans = collectCommentSpans();

// Rebuild [start, end) with every overlapping comment span replaced by ONE
// space, never the empty string: empty-string excision fuses the two tokens a
// tight inline comment sat between, so `typeof/* c */'x'` would hash the same
// as `typeof'x'`.
function textWithoutComments(start, end) {
  let out = '';
  let cursor = start;
  for (const [a, b] of commentSpans) {
    if (b <= start) {
      continue;
    }
    if (a >= end) {
      break;
    }
    const from = Math.max(a, start);
    const to = Math.min(b, end);
    out += source.slice(cursor, from) + ' ';
    cursor = to;
  }
  return out + source.slice(cursor, end);
}

function normalize(text) {
  return text.trim().replace(/\s+/g, ' ');
}

function rangeOf(node) {
  const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd() - 1);
  return [start.line + 1, end.line + 1];
}

// One node hashes as itself; several (each enclosing describe table, then the test) hash
// newline-joined, so a plain test's signal is unchanged by the join.
function signalFor(nodes) {
  const normalized = nodes
    .map((node) => normalize(textWithoutComments(node.getStart(sourceFile), node.getEnd())))
    .join('\n');
  const hex = createHash('sha256').update(normalized, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

// Resolve the root identifier of a (possibly chained) call expression's
// callee: expect(x).toBe(y) -> "expect"; expectTypeOf<T>().toEqualTypeOf<U>()
// -> "expectTypeOf"; assert.equal(...) -> "assert". Unwraps call, property-
// access, element-access, non-null, and parenthesized layers. Returns null
// when the callee root is not a bare identifier.
function rootCallName(callNode) {
  let expr = callNode.expression;
  for (;;) {
    if (ts.isCallExpression(expr)) {
      expr = expr.expression;
    } else if (ts.isPropertyAccessExpression(expr)) {
      expr = expr.expression;
    } else if (ts.isElementAccessExpression(expr)) {
      expr = expr.expression;
    } else if (ts.isNonNullExpression(expr)) {
      expr = expr.expression;
    } else if (ts.isParenthesizedExpression(expr)) {
      expr = expr.expression;
    } else {
      break;
    }
  }
  return ts.isIdentifier(expr) ? expr.text : null;
}

// Classify a test as "type-only" or "runtime" by inspecting its argument
// subtrees (title + callback body). Type-only = at least one type-level proof
// and zero runtime assertions. Defaults to "runtime" (enforce) when unsure, so
// a test with no assertions at all is never silently exempted from the gate.
function classifyKind(testNode) {
  let runtime = 0;
  let typeLevel = 0;

  const scan = (node) => {
    if (ts.isCallExpression(node)) {
      const name = rootCallName(node);
      if (name && RUNTIME_ASSERTION_NAMES.has(name)) {
        runtime += 1;
      } else if (name && TYPE_ASSERTION_NAMES.has(name)) {
        typeLevel += 1;
      }
    }
    ts.forEachChild(node, scan);
  };

  for (const arg of testNode.arguments) {
    scan(arg);
  }

  if (
    typeLevel === 0 &&
    TS_EXPECT_ERROR_DIRECTIVE.test(testNode.getText(sourceFile))
  ) {
    typeLevel += 1;
  }

  return runtime === 0 && typeLevel > 0 ? 'type-only' : 'runtime';
}

const lines = [];

// ancestors: one {title, expands, table} per enclosing describe, outermost
// first; table is a `.each`/`.for` describe's callee (`describe.each(rows)` or
// its tagged template), which the signal hashes with the test. unmatchable: true once an enclosing describe's
// title is not a literal (a template substitution, an identifier, any other
// expression): its runtime name is in no source text a pattern could match,
// and a static title further down cannot repair that, so it covers the subtree.
function visit(node, ancestors, unmatchable) {
  if (ts.isCallExpression(node)) {
    const blockKind = blockKindOf(node);
    const expands = calleeChainHasProperty(node, TITLE_EXPANDING_MODIFIERS);
    if (blockKind === 'test') {
      const title = unmatchable ? null : titleOf(node);
      const segments = [...ancestors, {title, expands}];
      const anyExpands = segments.some((segment) => segment.expands);
      const rowPattern = title !== null && anyExpands ? rowPatternFor(segments) : null;
      // Only a call declaring a test (a callback after its first argument) is
      // unmatchable: test.skip(), a hook, a step or test.use(...) declares none.
      const declares = node.arguments.slice(1).some((argument) => ts.isFunctionLike(argument)) &&
        !ts.isFunctionLike(node.arguments[0]) && !calleeChainHasProperty(node, new Set(['step']));
      const hashed = [...ancestors.flatMap(({table}) => table ?? []), node];
      if (title === null || (anyExpands && rowPattern === null)) {
        if (reportUnmatchable && declares) {
          lines.push(
            JSON.stringify({
              unmatchable: true,
              firstLine: rangeOf(node)[0],
              // A title that is no literal is named by its source text, so a
              // caller can still tell this test's body from another's.
              fullName: [
                ...ancestors.map((segment) => segment.title ?? '<computed>'),
                title ?? normalize(textWithoutComments(node.arguments[0].getStart(sourceFile), node.arguments[0].getEnd())),
              ].join(' '),
              signal: signalFor(hashed),
            }),
          );
        }
      } else {
        lines.push(
          JSON.stringify({
            fullName: segments.map((segment) => segment.title).join(' '),
            signal: signalFor(hashed),
            kind: classifyKind(node),
            firstLine: rangeOf(node)[0],
            ranges: [node, ...hashed.slice(0, -1)].map(rangeOf),
            ...(rowPattern === null ? {} : {rowPattern}),
          }),
        );
      }
      // A test call never nests further test/describe blocks worth tracking;
      // still descend in case of unusual nesting, but without pushing a title.
      ts.forEachChild(node, (child) => visit(child, ancestors, unmatchable));
      return;
    }
    if (blockKind === 'describe') {
      // Playwright's untitled test.describe(() => {...}) groups tests without
      // adding a title, so its children keep the enclosing names.
      const firstArgument = node.arguments[0];
      if (firstArgument && ts.isFunctionLike(firstArgument)) {
        ts.forEachChild(node, (child) => visit(child, ancestors, unmatchable));
        return;
      }
      const title = unmatchable ? null : titleOf(node);
      const segment = {title, expands, table: expands ? node.expression : null};
      ts.forEachChild(node, (child) =>
        visit(child, [...ancestors, segment], unmatchable || title === null),
      );
      return;
    }
  }
  ts.forEachChild(node, (child) => visit(child, ancestors, unmatchable));
}

if (/\.stories\.tsx?$/.test(filePath)) {
  try {
    lines.push(
      ...extractStorySignals({ts, sourceFile, textWithoutComments, normalize}),
    );
  } catch (err) {
    if (!(err instanceof StoryFileRefusal)) {
      throw err;
    }
    process.stderr.write(`extract-test-signals: ${err.describe(filePath)}\n`);
    process.exit(err.exitCode);
  }
} else {
  visit(sourceFile, [], false);
}

// The stdout-exit idiom: install this guard, write, then set process.exitCode.
// Never process.exit() after a stdout write. Both halves are load-bearing and
// they fail in opposite directions.
//
// Exiting explicitly truncates. A pipe-backed stdout is asynchronous on macOS,
// so process.exit() discards whatever has not flushed past the 64KB pipe
// buffer while still reporting success. A large enough test file would hand
// a reader a truncated record set and clear it on the tests whose records
// were cut.
//
// Not exiting explicitly throws. A reader that stops early (`| head`) closes
// the pipe mid-write, and with no listener node raises Unhandled 'error' on
// process.stdout, prints a stack trace, and exits 1. The reader got what it
// asked for, so that is a clean exit rather than a failure. The process.exit()
// below is the one place it is safe: the pipe is already gone, so there is
// nothing left to flush and nothing to truncate.
//
// The diagnostic failure paths above keep process.exit(N) and are outside this
// idiom, which governs stdout only. They have no choice: a module-top-level
// `return` is a SyntaxError in ESM, so exiting is the only way to stop the
// script there. Each writes one short stderr line, which clears in a single
// flush, and every caller keys on the exit code rather than on stderr content.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
  throw err;
});

if (lines.length > 0) {
  process.stdout.write(lines.join('\n') + '\n');
}
process.exitCode = 0;
