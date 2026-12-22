import {lookupOwn} from '../util/argv.js';

const KEBAB_PATTERN = /^[a-z][a-z\d]*(?:-[a-z\d]+)*$/u;
const LAYER_PATTERN = /^[a-zA-Z][\w-]*$/u;
const NAME_TOKEN_PATTERN =
  /^[a-zA-Z][a-zA-Z\d]*(?::[a-zA-Z][a-zA-Z\d]*(?:\([^)]*\))?)?$/u;

export const ALL_ENDPOINTS = ['get', 'post', 'put', 'delete'] as const;

export type Endpoint = (typeof ALL_ENDPOINTS)[number];

const ALL_ENDPOINTS_SET: ReadonlySet<string> = new Set(ALL_ENDPOINTS);

export type ParsedArgs = {
  endpoints: ReadonlySet<Endpoint>;
  fields: SchemaField[];
  json: boolean;
  layer: string | undefined;
  mocks: boolean;
  name: string;
  queriesOnly: boolean;
};

export type SchemaField = {
  /** field name in camelCase (client-side schema) */
  name: string;
  /** Zod expression for client schema (e.g. `z.string()`, `z.literal(['a','b'])`) */
  zodExpression: string;
};

// Argument parsing

type FlagMap = {
  endpoints?: string;
  json: boolean;
  layer?: string;
  mocks: boolean;
  positional: string[];
  queriesOnly: boolean;
  schema?: string;
};

const parseFlags = (argv: readonly string[]): FlagMap => {
  const result: FlagMap = {
    json: false,
    mocks: false,
    positional: [],
    queriesOnly: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg !== undefined) {
      if (arg === '--mocks') {
        result.mocks = true;
      } else if (arg === '--json') {
        result.json = true;
      } else if (arg === '--queries-only') {
        result.queriesOnly = true;
      } else if (arg === '--endpoints') {
        result.endpoints = argv[index + 1];
        index += 1;
      } else if (arg === '--schema') {
        result.schema = argv[index + 1];
        index += 1;
      } else if (arg === '--layer') {
        result.layer = argv[index + 1];
        index += 1;
      } else if (!arg.startsWith('--')) {
        result.positional.push(arg);
      }
    }
  }

  return result;
};

const parseEndpoints = (raw: string): Endpoint[] | null => {
  const tokens = raw.split(',').flatMap((token) => {
    const normalized = token.trim().toLowerCase();

    return normalized.length > 0 ? [normalized] : [];
  });

  if (tokens.length === 0) return null;

  const endpoints: Endpoint[] = [];

  for (const token of tokens) {
    if (!ALL_ENDPOINTS_SET.has(token)) return null;
    endpoints.push(token as Endpoint);
  }

  return endpoints;
};

const ENUM_PATTERN = /^enum\((.+)\)$/u;
const ZOD_TYPE_BUILDERS: Record<string, () => string> = {
  boolean: () => 'z.boolean()',
  datetime: () => 'z.iso.datetime()',
  number: () => 'z.number()',
  string: () => 'z.string()',
};

const getZodTypeBuilder = (base: string): (() => string) | undefined =>
  lookupOwn(ZOD_TYPE_BUILDERS, base);

const buildZodExpression = (typeToken: string): null | string => {
  const optional = typeToken.endsWith('?');
  const base = optional ? typeToken.slice(0, -1) : typeToken;
  const enumMatch = ENUM_PATTERN.exec(base);
  let expression: null | string = null;

  if (enumMatch === null) {
    const builder = getZodTypeBuilder(base);

    expression = builder === undefined ? null : builder();
  } else {
    const [, rawVariants] = enumMatch;

    if (rawVariants === undefined) return null;
    const variants = rawVariants.split(',').flatMap((value) => {
      const trimmed = value.trim();

      return trimmed.length > 0 ? [trimmed] : [];
    });

    if (variants.length === 0) return null;
    const quoted = variants.map((value) => `'${value}'`).join(', ');
    expression = `z.literal([${quoted}])`;
  }

  if (expression === null) return null;

  return optional ? `${expression}.nullish()` : expression;
};

const parseSchema = (raw: string): null | SchemaField[] => {
  const tokens = raw
    .split(',')
    // Re-join enum(...) bodies that were split on internal commas. We split the
    // raw string naïvely on commas first, then walk left-to-right re-fusing
    // tokens until parentheses balance.
    .reduce<string[]>((accumulator, piece) => {
      const last = accumulator.at(-1);
      const lastOpen = (last?.match(/\(/gu) ?? []).length;
      const lastClose = (last?.match(/\)/gu) ?? []).length;

      if (last !== undefined && lastOpen > lastClose) {
        accumulator[accumulator.length - 1] = `${last},${piece}`;
      } else {
        accumulator.push(piece);
      }

      return accumulator;
    }, [])
    .flatMap((part) => {
      const trimmed = part.trim();

      return trimmed.length > 0 ? [trimmed] : [];
    });

  if (tokens.length === 0) return null;

  const fields: SchemaField[] = [];

  for (const token of tokens) {
    const colon = token.indexOf(':');

    if (colon === -1) return null;
    const name = token.slice(0, colon).trim();
    const typeToken = token.slice(colon + 1).trim();

    if (name.length === 0 || !NAME_TOKEN_PATTERN.test(name)) return null;
    const zodExpression = buildZodExpression(typeToken);

    if (zodExpression === null) return null;
    fields.push({name, zodExpression});
  }

  return fields;
};

export const parseArgs = (
  argv: readonly string[]
): ParsedArgs | {error: string} => {
  const flags = parseFlags(argv);
  const name = flags.positional.at(0);

  if (name === undefined) return {error: 'missing required <name>'};

  if (!KEBAB_PATTERN.test(name)) {
    return {
      error: `<name> must be kebab-case (e.g. "projects", "user-settings"); got: ${name}`,
    };
  }

  if (
    flags.layer !== undefined &&
    (!LAYER_PATTERN.test(flags.layer) || flags.layer === 'api')
  ) {
    return {
      error: `--layer must name one domain-layer folder under app/services/ (not api); got: ${flags.layer}`,
    };
  }

  if (flags.queriesOnly) {
    if (flags.endpoints !== undefined || flags.schema !== undefined) {
      return {
        error: '--queries-only does not take --endpoints or --schema',
      };
    }

    if (flags.mocks) return {error: '--queries-only does not take --mocks'};

    return {
      endpoints: new Set(),
      fields: [],
      json: flags.json,
      layer: flags.layer,
      mocks: false,
      name,
      queriesOnly: true,
    };
  }

  if (flags.endpoints === undefined || flags.endpoints.length === 0) {
    return {error: '--endpoints is required'};
  }

  if (flags.schema === undefined || flags.schema.length === 0) {
    return {error: '--schema is required'};
  }

  const endpoints = parseEndpoints(flags.endpoints);

  if (endpoints === null) {
    return {
      error: `--endpoints must be a comma-separated subset of ${ALL_ENDPOINTS.join(',')}`,
    };
  }
  const fields = parseSchema(flags.schema);

  if (fields === null) {
    return {
      error:
        '--schema entries must look like "name:string" (allowed types: string, number, boolean, datetime, enum(a,b,...); append "?" for optional)',
    };
  }

  return {
    endpoints: new Set(endpoints),
    fields,
    json: flags.json,
    layer: flags.layer,
    mocks: flags.mocks,
    name,
    queriesOnly: false,
  };
};

const HELP_TEXT = `Usage: gaia scaffold service <name> --endpoints "get,post,put,delete" --schema "id:string,name:string"

  --endpoints "get,post,put,delete"  required: comma-separated subset of get/post/put/delete
  --schema "id:string,name:string"   required: comma-separated <name>:<type> pairs
                                      type ::= string | number | boolean | datetime |
                                               enum(<a>,<b>,...) | <type>?
  --layer <folder>                   domain-layer folder under app/services/; required only
                                      when more than one folder besides api exists there
  --mocks                            also emit MSW mocks under test/mocks/<name>/ and register them
  --queries-only                     write only queries.ts into an existing service folder
                                      (needs TanStack Query installed; replaces --endpoints
                                      and --schema, which are refused alongside it)
  --json                             emit ScaffoldResult JSON on stdout
`;

export const printHelp = (): void => {
  process.stdout.write(HELP_TEXT);
};
