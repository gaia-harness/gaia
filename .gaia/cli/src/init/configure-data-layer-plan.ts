import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  dataLayerTemplatePath,
  declaresTanstackQuery,
  hasQueryGetters,
  TANSTACK_QUERY_PACKAGE,
  TANSTACK_QUERY_VERSION,
} from '../scaffold/data-layer.js';
import {listSubdirectories, SNAKE_CASE_FLAG} from '../scaffold/layer.js';
import {deriveNames} from '../scaffold/service-names.js';

export type AnchorMiss = {file: string; message: string};

export type Plan = AnchorMiss | null | PlannedWrite;

/** One planned file write: an absolute path and its full next content. */
export type PlannedWrite = {content: string; file: string};

export const isAnchorMiss = (plan: Plan): plan is AnchorMiss =>
  plan !== null && 'message' in plan;

const readIfPresent = (file: string): null | string =>
  existsSync(file) ? readFileSync(file, 'utf8') : null;

const missingFile = (relative: string, edit: string): AnchorMiss => ({
  file: relative,
  message: `${relative}: file not found; ${edit}`,
});

/** Adds `import` after the last single-statement import, or at the top. */
const addImport = (source: string, statement: string): string => {
  let lastEnd = 0;

  for (const match of source.matchAll(/^import[^;]*;$/gmu)) {
    lastEnd = match.index + match[0].length;
  }

  if (lastEnd === 0) return `${statement}\n${source}`;

  return `${source.slice(0, lastEnd)}\n${statement}${source.slice(lastEnd)}`;
};

const JSON_INDENT = 2;

/** Index that keeps an already-sorted `names` list sorted once `name` is added. */
const sortedInsertIndex = (names: readonly string[], name: string): number => {
  const at = names.findIndex((existing) => existing > name);

  return at === -1 ? names.length : at;
};

export const planPackageJson = (packageDir: string): Plan => {
  const relative = 'package.json';
  const file = path.join(packageDir, relative);
  const source = readIfPresent(file);

  if (source === null) {
    return missingFile(
      relative,
      `add "${TANSTACK_QUERY_PACKAGE}": "${TANSTACK_QUERY_VERSION}" to dependencies`
    );
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(source);
  } catch {
    return {
      file: relative,
      message: `${relative}: not valid JSON; fix it, then rerun`,
    };
  }

  if (declaresTanstackQuery(parsed)) return null;

  const dependencies =
    parsed !== null && typeof parsed === 'object' ?
      (parsed as {dependencies?: unknown}).dependencies
    : undefined;

  if (
    dependencies === null ||
    typeof dependencies !== 'object' ||
    Array.isArray(dependencies)
  ) {
    return {
      file: relative,
      message: `${relative}: no "dependencies" object; add "${TANSTACK_QUERY_PACKAGE}": "${TANSTACK_QUERY_VERSION}" to dependencies by hand`,
    };
  }

  // Insert at the sorted position so the existing key order is left alone.
  const entries = Object.entries(dependencies as Record<string, unknown>);
  entries.splice(
    sortedInsertIndex(
      entries.map(([name]) => name),
      TANSTACK_QUERY_PACKAGE
    ),
    0,
    [TANSTACK_QUERY_PACKAGE, TANSTACK_QUERY_VERSION]
  );
  const next = {
    ...(parsed as Record<string, unknown>),
    dependencies: Object.fromEntries(entries),
  };
  const trailing = source.endsWith('\n') ? '\n' : '';

  return {
    content: `${JSON.stringify(next, null, JSON_INDENT)}${trailing}`,
    file,
  };
};

export const planStateIndex = (packageDir: string): Plan => {
  const relative = 'app/state/index.tsx';
  const file = path.join(packageDir, relative);
  const source = readIfPresent(file);
  const handEdit =
    'wrap the JSX child {children} in <QueryProvider> and import it from ./query-provider';

  if (source === null) return missingFile(relative, handEdit);

  if (source.includes('<QueryProvider>')) return null;

  const anchors = [...source.matchAll(/>\s*\{children\}\s*</gu)];

  if (anchors.length !== 1) {
    return {
      file: relative,
      message: `${relative}: expected exactly one JSX child {children} to wrap, found ${anchors.length}; ${handEdit}`,
    };
  }

  const fragment = /<>(\s*)\{children\}(\s*)<\/>/u;
  const wrapped =
    fragment.test(source) ?
      source.replace(fragment, '<QueryProvider>$1{children}$2</QueryProvider>')
    : source.replace(
        /(>\s*)\{children\}(\s*<)/u,
        '$1<QueryProvider>{children}</QueryProvider>$2'
      );

  return {
    content: addImport(
      wrapped,
      "import QueryProvider from './query-provider';"
    ),
    file,
  };
};

const DECORATOR_IMPORT =
  "import QueryClientDecorator from './decorators/query-client-decorator';";

export const planPreview = (packageDir: string): Plan => {
  const relative = '.storybook/preview.ts';
  const file = path.join(packageDir, relative);
  const source = readIfPresent(file);
  const handEdit =
    'add QueryClientDecorator to the decorators array and import it from ./decorators/query-client-decorator';

  if (source === null) return missingFile(relative, handEdit);

  if (source.includes('QueryClientDecorator')) return null;

  const shorthand = [...source.matchAll(/^[ \t]*decorators,[ \t]*$/gmu)];
  const literal = [...source.matchAll(/decorators:\s*\[[^\]\n]*\]/gu)];
  let next: null | string = null;

  if (shorthand.length === 1) {
    next = source.replace(
      /^([ \t]*)decorators,[ \t]*$/mu,
      '$1decorators: [...decorators, QueryClientDecorator],'
    );
  } else if (shorthand.length === 0 && literal.length === 1) {
    next = source.replace(
      /decorators:\s*\[([^\]\n]*)\]/u,
      (_whole, inner: string) => {
        const items = inner.trim().replace(/,$/u, '').trim();

        return items === '' ?
            'decorators: [QueryClientDecorator]'
          : `decorators: [${items}, QueryClientDecorator]`;
      }
    );
  }

  if (next === null) {
    return {
      file: relative,
      message: `${relative}: no single "decorators," property or one-line "decorators: [...]" array found; ${handEdit}`,
    };
  }

  return {content: addImport(next, DECORATOR_IMPORT), file};
};

export const planOptimizeDeps = (
  packageDir: string,
  relative: string
): Plan => {
  const file = path.join(packageDir, relative);
  const source = readIfPresent(file);
  const handEdit = `add '${TANSTACK_QUERY_PACKAGE}', to optimizeDeps.include in sorted position`;

  if (source === null) return missingFile(relative, handEdit);

  if (source.includes(`'${TANSTACK_QUERY_PACKAGE}'`)) return null;

  const anchors = [...source.matchAll(/optimizeDeps/gu)];
  const [anchor] = anchors;
  const includeAt =
    anchor === undefined ? -1 : source.indexOf('include:', anchor.index);
  const open = includeAt === -1 ? -1 : source.indexOf('[', includeAt);
  const close = open === -1 ? -1 : source.indexOf(']', open);
  const body = close === -1 ? '' : source.slice(open + 1, close);
  const lines = body.split('\n').filter((line) => line.trim() !== '');
  const quotedEntry = /^\s*'[^'\n]+',?\s*$/u;

  if (
    anchors.length !== 1 ||
    lines.length === 0 ||
    !lines.every((line) => quotedEntry.test(line))
  ) {
    return {
      file: relative,
      message: `${relative}: expected one optimizeDeps.include array with one quoted entry per line; ${handEdit}`,
    };
  }

  const indent = /^\s*/u.exec(lines[0] ?? '')?.[0] ?? '';
  const names = lines.map((line) => /'([^']+)'/u.exec(line)?.[1] ?? '');
  const withComma = lines.map((line) =>
    line.trimEnd().endsWith(',') ? line : `${line.trimEnd()},`
  );
  withComma.splice(
    sortedInsertIndex(names, TANSTACK_QUERY_PACKAGE),
    0,
    `${indent}'${TANSTACK_QUERY_PACKAGE}',`
  );

  return {
    content: `${source.slice(0, open + 1)}\n${withComma.join('\n')}${source.slice(close)}`,
    file,
  };
};

const TEMPLATE_TARGETS: readonly (readonly [string, string])[] = [
  ['query-client.ts.tmpl', 'app/query-client.ts'],
  ['query-provider.tsx.tmpl', 'app/state/query-provider.tsx'],
  [
    'query-client-decorator.tsx.tmpl',
    '.storybook/decorators/query-client-decorator.tsx',
  ],
];

export const planTemplateFiles = (packageDir: string): PlannedWrite[] =>
  TEMPLATE_TARGETS.flatMap(([template, target]) => {
    const file = path.join(packageDir, target);

    if (existsSync(file)) return [];

    return [
      {content: readFileSync(dataLayerTemplatePath(template), 'utf8'), file},
    ];
  });

/** Index of the matching `)` for the `(` at `open`, or -1. */
const closingParen = (source: string, open: number): number => {
  let depth = 0;

  for (let index = open; index < source.length; index += 1) {
    const char = source[index];

    if (char === '(') depth += 1;

    if (char === ')') {
      depth -= 1;

      if (depth === 0) return index;
    }
  }

  return -1;
};

export const planSnakeApi = (packageDir: string, layer: string): Plan => {
  const relative = `app/services/${layer}/api.ts`;
  const file = path.join(packageDir, relative);
  const source = readIfPresent(file);
  const handEdit = 'pass {isSnakeCaseEnabled: true} to the create() call';

  if (source === null) return missingFile(relative, handEdit);

  const call = /(?<![.\w])create\(/u.exec(source);
  const open = call === null ? -1 : call.index + call[0].length - 1;
  const close = open === -1 ? -1 : closingParen(source, open);
  const argument = close === -1 ? '' : source.slice(open + 1, close).trim();

  if (close === -1 || !(argument === '' || /^\{[\s\S]*\}$/u.test(argument))) {
    return {
      file: relative,
      message: `${relative}: no create() call with no argument or an object literal found; ${handEdit}`,
    };
  }

  const before = source.slice(0, open + 1);
  const after = source.slice(close);
  const existing = SNAKE_CASE_FLAG.exec(argument);
  const inner = argument.slice(1, -1);
  let nextArgument: string;

  if (argument === '' || (existing === null && inner.trim() === '')) {
    nextArgument = '{isSnakeCaseEnabled: true}';
  } else if (existing === null) {
    const indent = /\n([ \t]*)\S/u.exec(inner)?.[1];

    if (indent === undefined) {
      nextArgument = `{isSnakeCaseEnabled: true, ${inner.trimStart()}}`;
    } else {
      nextArgument = `{\n${indent}isSnakeCaseEnabled: true,${inner}}`;
    }
  } else {
    if (existing[1] === 'true') return null;
    nextArgument = argument.replace(
      SNAKE_CASE_FLAG,
      'isSnakeCaseEnabled: true'
    );
  }

  return {content: `${before}${nextArgument}${after}`, file};
};

/**
 * One `--queries-only` command per existing service that has a `requests.ts`
 * and no `queries.ts`, when `scaffold service --queries-only` would accept it.
 */
export const queriesOnlyHints = (packageDir: string): string[] => {
  const servicesDir = path.join(packageDir, 'app', 'services');

  return listSubdirectories(servicesDir)
    .filter((layer) => layer !== 'api')
    .flatMap((layer) =>
      listSubdirectories(path.join(servicesDir, layer)).flatMap((service) => {
        const folder = path.join(servicesDir, layer, service);
        const requests = readIfPresent(path.join(folder, 'requests.ts'));

        if (
          requests === null ||
          existsSync(path.join(folder, 'queries.ts')) ||
          !hasQueryGetters(requests, deriveNames(service))
        ) {
          return [];
        }

        return [
          `./.gaia/cli/gaia scaffold service ${service} --queries-only --layer ${layer}`,
        ];
      })
    );
};
