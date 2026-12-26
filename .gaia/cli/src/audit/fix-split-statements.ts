/**
 * Whether a split only moved code: a comparison of the top-level statements
 * and the comments between them, read by the TypeScript parser. It catches a
 * rewritten, added, lost or reordered statement, a moved one whose place in
 * the run order can matter, and an added comment that switches a lint rule or a
 * length limit off.
 */
import type {Node, SourceFile, Statement} from 'typescript';
import path from 'node:path';
import {linesLeft} from '../util/lines-left.js';
import type {Ts} from '../util/load-typescript.js';
import {freeWhereMoved, topLevelNames} from './fix-split-order.js';

/** One path a split changed; a text is undefined where the file is absent. */
export type SplitChange = {
  after: string | undefined;
  before: string | undefined;
  file: string;
};

const TYPESCRIPT_FILE = /\.tsx?$/;
const MODULE_EXTENSION = /\.[jt]sx?$/;

/** Whether `file` is one a split may touch: the gate typechecks no other kind, so a name a split drops would go unseen. */
export const isTypeScript = (file: string): boolean =>
  TYPESCRIPT_FILE.test(file);

type ModuleImport = {isBare: boolean; isTypeOnly: boolean; module: string};

/** The parts of one module the comparison reads. */
type ModuleParts = {
  /** The code statements, each by its text less any `export`. */
  code: {statement: Statement; text: string}[];
  /** The shebang and the comments outside any statement, less those sharing a line with a `code` statement. */
  comments: string[];
  /** The modules it imports or re-exports from, in order. */
  imports: ModuleImport[];
  names: Set<string>;
};

const readImport = (ts: Ts, statement: Statement): ModuleImport | undefined => {
  if (
    !ts.isImportDeclaration(statement) &&
    !ts.isExportDeclaration(statement)
  ) {
    return undefined;
  }

  const {moduleSpecifier} = statement;

  if (moduleSpecifier === undefined || !ts.isStringLiteral(moduleSpecifier)) {
    return undefined;
  }

  const {text: module} = moduleSpecifier;

  if (ts.isExportDeclaration(statement)) {
    const {isTypeOnly} = statement;

    return {isBare: false, isTypeOnly, module};
  }

  const {importClause} = statement;

  return {
    isBare: importClause === undefined,
    isTypeOnly: importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword,
    module,
  };
};

// Where a statement's own lines start and end: a comment that shares a line
// with it is part of it.
const spanOf = (
  ts: Ts,
  source: SourceFile,
  statement: Statement
): {end: number; start: number} => {
  const {text} = source;
  const start = (
    ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? []
  ).reduceRight(
    (from, comment) =>
      text.slice(comment.end, from).includes('\n') ? from : comment.pos,
    statement.getStart(source)
  );

  return {
    end:
      ts.getTrailingCommentRanges(text, statement.end)?.at(-1)?.end ??
      statement.end,
    start,
  };
};

const readModule = (ts: Ts, file: string, text = ''): ModuleParts => {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const isWiring = (statement: Statement): boolean =>
    ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement);
  const commentsBefore = (node: Node, end: number): string[] =>
    (ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [])
      .filter((comment) => comment.pos < end)
      .map((comment) => text.slice(comment.pos, comment.end));
  const [firstLine = ''] = text.split('\n', 1);

  return {
    code: source.statements
      .filter((statement) => !isWiring(statement))
      .map((statement) => {
        const {end, start} = spanOf(ts, source, statement);

        return {
          statement,
          // A moved declaration may gain or lose `export`.
          text: text.slice(start, end).replace(/^export (?!default\b)/, ''),
        };
      }),
    comments: [
      ...(firstLine.startsWith('#!') ? [firstLine] : []),
      ...source.statements.flatMap((statement) =>
        isWiring(statement) ?
          [
            ...commentsBefore(statement, statement.end),
            ...(ts.getTrailingCommentRanges(text, statement.end) ?? []).map(
              (comment) => text.slice(comment.pos, comment.end)
            ),
          ]
        : commentsBefore(statement, spanOf(ts, source, statement).start)
      ),
      ...commentsBefore(source.endOfFileToken, text.length),
    ],
    imports: source.statements.flatMap(
      (statement) => readImport(ts, statement) ?? []
    ),
    names: topLevelNames(ts, source),
  };
};

const textsOf = ({code}: ModuleParts): string[] => code.map(({text}) => text);

const modulesOf = ({imports}: ModuleParts): string[] =>
  imports.map(({module}) => module);

const shown = (text = ''): string => text.split('\n', 1)[0] ?? '';

const moduleStem = (file: string): string => file.replace(MODULE_EXTENSION, '');

type Created = {file: string; parts: ModuleParts};

type Shrunk = {after: ModuleParts; before: ModuleParts; file: string};

const lostFrom = ({after, before}: Shrunk): string[] => [
  ...linesLeft(textsOf(before), textsOf(after)),
  ...linesLeft(before.comments, after.comments),
];

// Per file: another split file's imports keep nothing here, its new file's
// included. A new file speaks for a shrunk one that imports it, or that holds
// what no other shrunk file lost.
const lostImport = (
  shrunk: readonly Shrunk[],
  created: readonly Created[]
): string | undefined => {
  const lost = shrunk.flatMap(lostFrom);

  return shrunk.flatMap((change) => {
    const {after, before, file} = change;
    const own = modulesOf(after);
    const imported = new Set(
      own.map((module) =>
        moduleStem(path.posix.join(path.posix.dirname(file), module))
      )
    );
    const lostHere = lostFrom(change);
    const lostElsewhere = new Set(linesLeft(lost, lostHere));
    const onlyLostHere = new Set(
      lostHere.filter((text) => !lostElsewhere.has(text))
    );
    const homes = created.filter(
      ({file: home, parts}) =>
        imported.has(moduleStem(home)) ||
        [...textsOf(parts), ...parts.comments].some((text) =>
          onlyLostHere.has(text)
        )
    );
    const kept = new Set([
      ...own,
      ...homes.flatMap(({parts}) => modulesOf(parts)),
    ]);

    return modulesOf(before).filter((module) => !kept.has(module));
  })[0];
};

const isSubsequence = (
  texts: readonly string[],
  of: readonly string[]
): boolean => {
  let next = 0;

  for (const text of of) {
    if (text === texts[next]) next += 1;
  }

  return next === texts.length;
};

// The imports left once the types are erased.
const evaluated = ({imports}: ModuleParts): ModuleImport[] =>
  imports.filter(({isTypeOnly}) => !isTypeOnly);

// An import with no names is there for its effect, which can rest on every
// module imported ahead of it and on none that was not.
const isEffectOrderKept = ({after, before}: Shrunk): boolean => {
  const ran = evaluated(before);
  const lead = ran.slice(0, ran.findLastIndex(({isBare}) => isBare) + 1);
  const now = evaluated(after);

  return lead.every(({module}, index) => now[index]?.module === module);
};

const orderProblem = (
  ts: Ts,
  shrunk: readonly Shrunk[],
  created: readonly Created[]
): string | undefined => {
  for (const change of shrunk) {
    const {after, before, file} = change;

    if (!isSubsequence(textsOf(after), textsOf(before))) {
      return `the statements left in ${file} changed order`;
    }

    if (!isEffectOrderKept(change)) {
      return `the imports ${file} runs for their effect changed order`;
    }

    const lost = new Set(linesLeft(textsOf(before), textsOf(after)));
    const free = freeWhereMoved(
      ts,
      {moved: lost, names: before.names},
      created.map(({parts}) => parts.code)
    );
    const fixed = before.code.find(
      ({text}) => lost.has(text) && !free.has(text)
    );

    if (fixed !== undefined) {
      return `a moved statement may depend on when it runs: ${shown(fixed.text)}`;
    }
  }

  return undefined;
};

// Every statement and comment lost stands in a new file, and nothing but
// wiring and comments was added.
const contentProblem = (
  shrunk: readonly Shrunk[],
  created: readonly Created[]
): string | undefined => {
  const lost = shrunk.flatMap(lostFrom);
  const [unmoved] = linesLeft(
    lost,
    created.flatMap(({parts}) => [...textsOf(parts), ...parts.comments])
  );

  if (unmoved !== undefined) {
    return `a line was lost or changed: ${shown(unmoved)}`;
  }

  const dropped = lostImport(shrunk, created);

  if (dropped !== undefined) return `an import was lost: ${dropped}`;

  // A statement that moved is taken off once for each time it was lost.
  let moved: readonly string[] = lost;

  for (const {file, parts} of created) {
    const [added] = linesLeft(textsOf(parts), moved);

    if (added !== undefined) return `${file} gained a line: ${shown(added)}`;

    moved = linesLeft(moved, textsOf(parts));
  }

  for (const {after, before, file} of shrunk) {
    const [added] = linesLeft(textsOf(after), textsOf(before));

    if (added !== undefined) return `${file} gained a line: ${shown(added)}`;
  }

  return undefined;
};

// A comment that switches a lint rule off or exempts a file from a length
// limit would pass a split that did not shrink anything. Matched in the whole
// text, so that one inside a statement or an import list is seen too.
const SWITCH_COMMENT =
  /\/\/\s*(?:eslint-disable|gaia-line-limit:).*|\/\*\s*(?:eslint(?:-disable(?:-next-line|-line)?)?(?=[\s*])|gaia-line-limit:)[\s\S]*?\*\//g;

const switchesIn = (text = ''): string[] =>
  (text.match(SWITCH_COMMENT) ?? []).map((comment) => comment.trimEnd());

// One the split files already held may be copied to a new file.
const switchProblem = (changes: readonly SplitChange[]): string | undefined => {
  const held = new Set(changes.flatMap(({before}) => switchesIn(before)));
  const added = changes
    .flatMap(({after}) => switchesIn(after))
    .find((comment) => !held.has(comment));

  return added === undefined ? undefined : (
      `a comment that switches a check off was added: ${shown(added)}`
    );
};

/**
 * Why `changes` are not a pure move out of `overLimit` into new files, or
 * undefined when they are: every changed file is TypeScript; every statement and
 * comment an over-limit file lost, imports, export lists and re-exports aside,
 * stands in a new file; what stayed kept its order; no moved statement can
 * depend on when it runs; every module the file imported or re-exported from is
 * still named by it or a new file made from it; and anything else added is an
 * import, an export list, a re-export or a comment, none that switches a lint
 * rule or a length limit off. A declaration may gain or lose `export`. A dropped export or imported name is not checked here: the
 * typecheck catches it. Without a compiler nothing is proven, so the split is
 * refused.
 */
export const splitProblem = (
  changes: readonly SplitChange[],
  overLimit: readonly string[],
  ts: Ts | undefined
): string | undefined => {
  if (ts === undefined) return 'the TypeScript compiler could not be loaded';

  const stranger = changes.find(
    ({after, before, file}) =>
      before !== undefined && (after === undefined || !overLimit.includes(file))
  );

  if (stranger !== undefined) {
    return `the split changed ${stranger.file}, which is not over the limit, or deleted it`;
  }

  if (changes.every(({before}) => before !== undefined)) {
    return 'no new file was made';
  }

  const untyped = changes.find(({file}) => !isTypeScript(file));

  if (untyped !== undefined) {
    return `the split changed ${untyped.file}, which is not TypeScript`;
  }

  const shrunk = changes
    .filter(({before}) => before !== undefined)
    .map(({after, before, file}) => ({
      after: readModule(ts, file, after),
      before: readModule(ts, file, before),
      file,
    }));
  const created = changes
    .filter(({before}) => before === undefined)
    .map(({after, file}) => ({file, parts: readModule(ts, file, after)}));

  return (
    contentProblem(shrunk, created) ??
    switchProblem(changes) ??
    orderProblem(ts, shrunk, created)
  );
};
