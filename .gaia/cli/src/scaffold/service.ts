/**
 * `gaia scaffold service <name>` handler.
 *
 * Replaces the prose `new-service` skill. Emits the per-service folder
 * (`app/services/<layer>/<name>/`) with parsers, types, requests, urls, and a
 * barrel, and when `--mocks` is passed, the matching MSW mock collection
 * under `test/mocks/<name>/` plus an alphabetical insert into
 * `test/mocks/database.ts`. When TanStack Query is installed and the service
 * has a `get` endpoint, it also emits `queries.ts` (key factory plus
 * `queryOptions`).
 *
 * Contract notes:
 *   - `<layer>` is the domain-layer folder under `app/services/`: `--layer`
 *     when passed, else the single directory there other than `api`. The
 *     template ships it as `gaia` and adopters rename it, so it is never
 *     hardcoded.
 *   - `queries.ts` is not exported from the service barrel; routes import it
 *     by path so server-only code never pulls in the Query runtime.
 *   - `--queries-only` writes just `queries.ts` into an existing service
 *     folder, for a service scaffolded before Query was turned on. It refuses
 *     when Query is not installed or `requests.ts` lacks the two getters
 *     `queries.ts` calls.
 *   - Endpoint flag drives which request functions, mock files, and the
 *     handlers-array order. The set is closed: get/post/put/delete only.
 */
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import {
  hasTanstackQuery,
  missingQueryGetters,
  QUERY_ON_INIT_COMMAND,
} from './data-layer.js';
import {ensureDir, writeAndRecord} from './fs.js';
import {isSnakeCaseLayer, resolveLayer} from './layer.js';
import {resolveScaffoldTarget, splitPackageFlag} from './resolve-target.js';
import {parseArgs, printHelp} from './service-args.js';
import type {Endpoint, ParsedArgs, SchemaField} from './service-args.js';
import {planDatabaseBarrel} from './service-database.js';
import type {DatabaseBarrelPlan} from './service-database.js';
import {
  composeMockBarrel,
  renderClientFields,
  renderServerFields,
} from './service-mocks.js';
import {deriveNames} from './service-names.js';
import type {DerivedNames} from './service-names.js';
import {renderTemplate, templatePath} from './template.js';
import type {TemplateVars} from './template.js';
import type {ScaffoldResult} from './types.js';

const userError = (message: string, subcommand: string): number => {
  structuredError({code: 'invalid_arguments', message, subcommand});

  return EXIT_CODES.UNKNOWN_SUBCOMMAND;
};

// Emit

type EmitContext = {
  derived: DerivedNames;
  endpoints: ReadonlySet<Endpoint>;
  fields: SchemaField[];
  isSnakeCaseWire: boolean;
  layer: string;
  mocks: boolean;
  repoRoot: string;
};

const renderServiceTemplate = (
  templateName: string,
  vars: TemplateVars
): string => renderTemplate(templatePath(templateName), vars);

const baseTemplateVars = (derived: DerivedNames): TemplateVars => ({
  name: derived.name,
  NAME_UPPER: derived.NAME_UPPER,
  Plural: derived.Plural,
  plural: derived.plural,
  Singular: derived.Singular,
  singular: derived.singular,
});

const writeQueries = (
  serviceDir: string,
  baseVars: TemplateVars,
  result: ScaffoldResult
): void => {
  writeAndRecord(
    path.join(serviceDir, 'queries.ts'),
    renderServiceTemplate('service/queries.ts.tmpl', baseVars),
    result
  );
};

const composeRequestsImports = (
  derived: DerivedNames,
  endpoints: ReadonlySet<Endpoint>
): string => {
  const hasSchemaCall =
    endpoints.has('get') || endpoints.has('post') || endpoints.has('put');
  const hasInput = endpoints.has('post') || endpoints.has('put');
  const typeNames = [
    derived.Singular,
    ...(hasInput ? [`${derived.Singular}Input`] : []),
    ...(endpoints.has('get') ? [derived.Plural] : []),
  ];
  const parserNames = [
    ...(endpoints.has('get') ? [`${derived.plural}Schema`] : []),
    ...(hasSchemaCall ? [`${derived.singular}Schema`] : []),
  ];

  return [
    hasSchemaCall ?
      "import {api, envelope} from '../api';"
    : "import {api} from '../api';",
    ...(parserNames.length > 0 ?
      [`import {${parserNames.join(', ')}} from './parsers';`]
    : []),
    ...(hasSchemaCall ?
      [`import type {${typeNames.join(', ')}} from './types';`]
    : []),
    `import {${derived.NAME_UPPER}_URLS} from './urls';`,
  ].join('\n');
};

const emitServiceFiles = (
  context: EmitContext,
  result: ScaffoldResult
): void => {
  const {derived, endpoints, fields, layer, repoRoot} = context;
  const serviceDir = path.join(
    repoRoot,
    'app',
    'services',
    layer,
    derived.name
  );
  ensureDir(serviceDir);

  const baseVars = baseTemplateVars(derived);

  // Server-owned fields stay out of the input a form submits.
  const hasId = fields.some((field) => field.name === 'id');
  const parsersBody = renderServiceTemplate('service/parsers.ts.tmpl', {
    ...baseVars,
    fields: renderClientFields(fields),
    inputSchemaExpression:
      hasId ?
        `${derived.singular}Schema.omit({id: true})`
      : `${derived.singular}Schema`,
  });
  writeAndRecord(path.join(serviceDir, 'parsers.ts'), parsersBody, result);

  const typesBody = renderServiceTemplate('service/types.ts.tmpl', baseVars);
  writeAndRecord(path.join(serviceDir, 'types.ts'), typesBody, result);

  const requestsBody = renderServiceTemplate('service/requests.ts.tmpl', {
    ...baseVars,
    hasDelete: endpoints.has('delete'),
    hasGet: endpoints.has('get'),
    hasPost: endpoints.has('post'),
    hasPut: endpoints.has('put'),
    importLines: composeRequestsImports(derived, endpoints),
  });
  writeAndRecord(path.join(serviceDir, 'requests.ts'), requestsBody, result);

  const urlsBody = renderServiceTemplate('service/urls.ts.tmpl', baseVars);
  writeAndRecord(path.join(serviceDir, 'urls.ts'), urlsBody, result);

  const indexBody = renderServiceTemplate('service/index.ts.tmpl', baseVars);
  writeAndRecord(path.join(serviceDir, 'index.ts'), indexBody, result);

  if (endpoints.has('get') && hasTanstackQuery(repoRoot)) {
    writeQueries(serviceDir, baseVars, result);
  }
};

const emitMockFiles = (
  context: EmitContext,
  databaseBarrel: DatabaseBarrelPlan | undefined,
  result: ScaffoldResult
): void => {
  const {derived, endpoints, fields, isSnakeCaseWire, layer, repoRoot} =
    context;
  const mockDir = path.join(repoRoot, 'test', 'mocks', derived.name);
  ensureDir(mockDir);

  const baseVars: TemplateVars = {...baseTemplateVars(derived), layer};

  const dataBody = renderServiceTemplate('service/mock.data.ts.tmpl', {
    ...baseVars,
    serverFields: renderServerFields(fields, isSnakeCaseWire),
  });
  writeAndRecord(path.join(mockDir, 'data.ts'), dataBody, result);

  if (endpoints.has('get')) {
    writeAndRecord(
      path.join(mockDir, 'get.ts'),
      renderServiceTemplate('service/mock.get.ts.tmpl', baseVars),
      result
    );
  }

  if (endpoints.has('post')) {
    writeAndRecord(
      path.join(mockDir, 'post.ts'),
      renderServiceTemplate('service/mock.post.ts.tmpl', baseVars),
      result
    );
  }

  if (endpoints.has('put')) {
    writeAndRecord(
      path.join(mockDir, 'put.ts'),
      renderServiceTemplate('service/mock.put.ts.tmpl', baseVars),
      result
    );
  }

  if (endpoints.has('delete')) {
    writeAndRecord(
      path.join(mockDir, 'delete.ts'),
      renderServiceTemplate('service/mock.delete.ts.tmpl', baseVars),
      result
    );
  }

  const barrelBody = renderServiceTemplate('service/mock.index.ts.tmpl', {
    ...baseVars,
    ...composeMockBarrel(endpoints),
  });
  writeAndRecord(path.join(mockDir, 'index.ts'), barrelBody, result);

  // Edit the database barrel; only when --mocks, otherwise no edit.
  if (databaseBarrel === undefined) return;

  if (databaseBarrel.next === undefined) {
    result.skipped.push(databaseBarrel.path);
  } else {
    atomicWriteFileSync(databaseBarrel.path, databaseBarrel.next);
    result.edited.push(databaseBarrel.path);
  }
};

const emitQueriesOnly = (
  context: EmitContext,
  result: ScaffoldResult
): string | undefined => {
  const {derived, layer, repoRoot} = context;

  if (!hasTanstackQuery(repoRoot)) {
    return `TanStack Query is not installed; run \`${QUERY_ON_INIT_COMMAND}\` first`;
  }

  const serviceDir = path.join(
    repoRoot,
    'app',
    'services',
    layer,
    derived.name
  );
  const requestsPath = path.join(serviceDir, 'requests.ts');

  if (!existsSync(requestsPath)) {
    return `service folder not found or has no requests.ts: app/services/${layer}/${derived.name}/`;
  }

  const requests = readFileSync(requestsPath, 'utf8');
  const missing = missingQueryGetters(requests, derived);

  if (missing.length > 0) {
    return `requests.ts must export ${missing.join(' and ')} for queries.ts to call`;
  }

  writeQueries(serviceDir, baseTemplateVars(derived), result);

  return undefined;
};

const printResult = (result: ScaffoldResult, json: boolean): void => {
  if (json) {
    process.stdout.write(`${JSON.stringify(result)}\n`);

    return;
  }

  for (const created of result.written) process.stdout.write(`+ ${created}\n`);
  for (const edited of result.edited) process.stdout.write(`~ ${edited}\n`);
  for (const skipped of result.skipped) process.stdout.write(`= ${skipped}\n`);
};

// Public entry

export type ServiceRunOptions = {
  /** Directory the command runs in; tests pass a sandbox dir. Defaults to `process.cwd()`. The package root comes from the registry. */
  cwd?: string;
};

const emitRequested = (
  parsed: ParsedArgs,
  context: EmitContext,
  result: ScaffoldResult
): string | undefined => {
  if (parsed.queriesOnly) return emitQueriesOnly(context, result);
  const databaseBarrel =
    parsed.mocks ?
      planDatabaseBarrel(context.repoRoot, context.derived)
    : undefined;
  emitServiceFiles(context, result);
  if (parsed.mocks) emitMockFiles(context, databaseBarrel, result);

  return undefined;
};

export const run = (
  argv: readonly string[],
  options: ServiceRunOptions = {}
): number => {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    printHelp();

    return EXIT_CODES.OK;
  }

  const split = splitPackageFlag(argv, 'scaffold service');

  if (split === undefined) return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  const parsed = parseArgs(split.argv);

  if ('error' in parsed) {
    return userError(parsed.error, 'scaffold service');
  }

  const target = resolveScaffoldTarget(
    options.cwd ?? process.cwd(),
    'scaffold service',
    split.packageName
  );

  if (target === undefined) return EXIT_CODES.CONFIG_INVALID;
  const repoRoot = target.packageDir;
  const resolved = resolveLayer(repoRoot, parsed.layer);

  if ('error' in resolved) {
    return userError(resolved.error, 'scaffold service');
  }

  const result: ScaffoldResult = {edited: [], skipped: [], written: []};
  const context: EmitContext = {
    derived: deriveNames(parsed.name),
    endpoints: parsed.endpoints,
    fields: parsed.fields,
    isSnakeCaseWire: isSnakeCaseLayer(repoRoot, resolved.layer),
    layer: resolved.layer,
    mocks: parsed.mocks,
    repoRoot,
  };

  try {
    const refusal = emitRequested(parsed, context, result);

    if (refusal !== undefined) return userError(refusal, 'scaffold service');
  } catch (error) {
    structuredError({
      code: 'scaffold_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'scaffold service',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  printResult(result, parsed.json);

  return EXIT_CODES.OK;
};
