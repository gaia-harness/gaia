/**
 * Inlines each factory-built story export (`export const X = makeStory('x')`)
 * into a direct `meta.story({...})` call under the same export name, so its
 * story id is unchanged. Storybook's CSF indexer registers only exports it
 * reads as story calls: a factory-call export is never indexed, so a
 * `.test()` attached to it would dereference nothing.
 */
import type {
  CallExpression,
  ObjectLiteralExpression,
  SourceFile,
  VariableDeclaration,
} from 'typescript';
import {hasModifier} from '../../util/typescript-nodes.js';
import {
  countIdentifiers,
  exportedDeclarations,
  factoryCallOf,
  findMetaBinding,
  findPreviewImport,
  parseSource,
  topLevelFunctions,
  unwrapExpression,
} from './ast.js';
import type {StoryFactory, Ts} from './ast.js';
import {isCopyable, isDefined} from './copyable.js';
import {
  hasDependentDefault,
  isCaptured,
  isOmitted,
  readsFactoryScope,
} from './parameter-bindings.js';
import type {Bindings} from './parameter-bindings.js';
import {substitute, writtenNames} from './substitute.js';
import {
  applyEdits,
  dropTypeAnnotation,
  removeStatementEdit,
} from './text-edits.js';
import type {TextEdit} from './text-edits.js';

/** The object literal a factory returns, unwrapping a `meta.story(...)` wrapper. */
const returnedObject = (
  ts: Ts,
  factory: StoryFactory
): ObjectLiteralExpression | undefined => {
  const {body} = factory.node;

  if (!body) return undefined;
  const statements = ts.isBlock(body) ? body.statements : [];
  const [only] = statements;
  const blockReturn =
    only && statements.length === 1 && ts.isReturnStatement(only) ?
      only.expression
    : undefined;
  const returned = ts.isBlock(body) ? blockReturn : body;

  if (!returned) return undefined;
  const value = unwrapExpression(ts, returned);
  const [storyArgument] = ts.isCallExpression(value) ? value.arguments : [];
  const isStoryCall =
    ts.isCallExpression(value) &&
    ts.isPropertyAccessExpression(value.expression) &&
    value.expression.name.text === 'story' &&
    value.arguments.length === 1;
  const object =
    isStoryCall && storyArgument ? unwrapExpression(ts, storyArgument) : value;

  return ts.isObjectLiteralExpression(object) ? object : undefined;
};

const metaNameOf = (ts: Ts, file: SourceFile): string => {
  const previewImport = findPreviewImport(ts, file);

  return (
    (previewImport && findMetaBinding(ts, file, previewImport.name)?.name) ??
    'meta'
  );
};

/**
 * Each parameter of the factory bound to its call argument or default, in the
 * order a call evaluates them: every passed argument, then each default.
 */
const bindArguments = (
  ts: Ts,
  source: string,
  {call, factory}: {call: CallExpression; factory: StoryFactory}
): Bindings => {
  const bound = factory.node.parameters.map((parameter, index) => {
    const passed = call.arguments[index];
    const isDefaulted = isOmitted(ts, passed);
    const argument = isDefaulted ? parameter.initializer : passed;
    const text =
      argument ? source.slice(argument.getStart(), argument.end) : 'undefined';

    return {
      entry: [parameter.name.getText(), {node: argument, text}] as const,
      isDefaulted,
    };
  });

  return new Map(
    bound
      .toSorted((a, b) => Number(a.isDefaulted) - Number(b.isDefaulted))
      .map(({entry}) => entry)
  );
};

/** The edits inlining one factory-built export, or undefined when it cannot be. */
const inlineEdits = (
  ts: Ts,
  source: string,
  {
    declaration,
    functions,
    metaName,
    reassigned,
  }: {
    declaration: VariableDeclaration;
    functions: Map<string, StoryFactory>;
    metaName: string;
    reassigned: ReadonlySet<string>;
  }
): undefined | {edits: TextEdit[]; factory: StoryFactory} => {
  const {initializer} = declaration;
  const built = factoryCallOf(ts, initializer, functions);

  if (!built || !initializer) return undefined;
  const {call, factory} = built;
  const literal = returnedObject(ts, factory);
  const plainCall =
    factory.node.parameters.every(
      (parameter) =>
        ts.isIdentifier(parameter.name) && !parameter.dotDotDotToken
    ) &&
    !call.arguments.some(
      (argument) =>
        ts.isSpreadElement(argument) ||
        // `void fn()` gives the default and still runs `fn`.
        (ts.isVoidExpression(unwrapExpression(ts, argument)) &&
          !isOmitted(ts, argument))
    ) &&
    // Inlining drops an argument past the last parameter, side effects included.
    call.arguments
      .slice(factory.node.parameters.length)
      .every((argument) => isCopyable(ts, argument)) &&
    // An argument that may be `undefined` would lose the parameter's default.
    factory.node.parameters.every(({initializer: fallback}, index) => {
      const passed = call.arguments[index];

      return (
        !fallback || !passed || isOmitted(ts, passed) || isDefined(ts, passed)
      );
    });

  if (!literal || !plainCall) return undefined;
  const bindings = bindArguments(ts, source, built);
  const moved = [literal, ...[...bindings.values()].map(({node}) => node)];

  if (
    hasDependentDefault(ts, {...built, bindings}) ||
    isCaptured(ts, literal, bindings) ||
    moved.some((node) => node && readsFactoryScope(ts, node, factory))
  ) {
    return undefined;
  }
  const objectText = substitute(ts, source, {
    bindings,
    literal,
    reassigned,
  });

  if (objectText === undefined) return undefined;

  return {
    edits: [
      ...dropTypeAnnotation(declaration),
      {
        end: initializer.end,
        start: initializer.getStart(),
        text: `${metaName}.story(${objectText})`,
      },
    ],
    factory,
  };
};

/** Inlines the named factory-built exports; names each inline and each it could not. */
export const inlineFactoryExports = (
  ts: Ts,
  source: string,
  {exportNames, filePath}: {exportNames: readonly string[]; filePath: string}
): {notes: string[]; refusedExports?: string[]; source: string} => {
  const file = parseSource(ts, source, filePath);
  const functions = topLevelFunctions(ts, file);
  const metaName = metaNameOf(ts, file);
  const notes: string[] = [];
  const refusedExports: string[] = [];
  const edits: TextEdit[] = [];
  const used = new Set<string>();
  const reassigned = writtenNames(ts, file);
  const targets = exportedDeclarations(ts, file).filter(
    ({declaration, name}) =>
      exportNames.includes(name) &&
      factoryCallOf(ts, declaration.initializer, functions)
  );

  for (const {declaration, name} of targets) {
    const inlined = inlineEdits(ts, source, {
      declaration,
      functions,
      metaName,
      reassigned,
    });

    if (inlined) {
      edits.push(...inlined.edits);
      used.add(inlined.factory.name);
      notes.push(
        `inlined the factory-built story ${name} into a direct meta.story()`
      );
    } else {
      refusedExports.push(name);
      notes.push(
        `could not inline the factory-built story ${name}: its factory is not a plain object factory or reads its own \`arguments\` or type parameter, or an argument that may be undefined is passed for a parameter with a default, or inlining it would change what a parameter or argument means or how often or in what order an argument is evaluated, or put an argument where it is not valid code`
      );
    }
  }
  const inlinedSource = applyEdits(source, edits);
  const after = parseSource(ts, inlinedSource, filePath);
  const removals = [...topLevelFunctions(ts, after).values()]
    .filter(
      (factory) =>
        used.has(factory.name) &&
        countIdentifiers(ts, after, factory.name) === 1 &&
        // Another file may import an exported factory.
        !hasModifier(ts, factory.statement, ts.SyntaxKind.ExportKeyword) &&
        // Removing the statement would take the values declared beside it.
        !(
          ts.isVariableStatement(factory.statement) &&
          factory.statement.declarationList.declarations.length > 1
        )
    )
    .map((factory) =>
      removeStatementEdit(ts, inlinedSource, factory.statement)
    );

  return {
    notes,
    ...(refusedExports.length > 0 && {refusedExports}),
    source: applyEdits(inlinedSource, removals),
  };
};
