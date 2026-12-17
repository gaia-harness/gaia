import {takeNonFlagValue} from '../util/argv.js';

export const PASCAL_CASE_PATTERN = /^[A-Z][\dA-Za-z]*$/u;
const KEBAB_CASE_PATTERN = /^[a-z][\da-z]*(?:-[\da-z]+)*$/u;
const PROP_NAME_PATTERN = /^[A-Za-z_][\w$]*$/u;

const COMPONENTS_DEFAULT_PARENT = 'app/components';

// lodash's word split, ordinals included. Input is a validated identifier, so
// backtracking cost is bounded by its length.
/* eslint-disable sonarjs/super-linear-regex -- bounded identifier input */
const KEBAB_WORD_PATTERN =
  /[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|\d*(?:1ST|2ND|3RD|(?![123])\dTH)(?=\b|[a-z_])|\d*(?:1st|2nd|3rd|(?![123])\dth)(?=\b|[A-Z_])|\d+/gu;
/* eslint-enable sonarjs/super-linear-regex */

/**
 * lodash `kebabCase` for the ASCII alphanumeric names this command accepts:
 * words split on a lower-to-upper boundary, an acronym-to-word boundary
 * (`HTMLView` -> `HTML`, `View`) and every digit run (`Heading2` ->
 * `Heading`, `2`) except ordinals (`1st`), lowercased and joined with `-`. The linter's filename
 * transform uses lodash, so the folder name must come from the same split.
 */
export const toKebabCase = (value: string): string =>
  (value.match(KEBAB_WORD_PATTERN) ?? []).join('-').toLowerCase();

const NO_STORY_MESSAGE =
  "--no-story is not supported: the story is the component's test (render, play and accessibility check), so a component cannot be scaffolded without one.";

const NAME_FORMS_MESSAGE =
  'use kebab-case (price-tag) or PascalCase (PriceBadge)';

/** `price-tag` -> `PriceTag`: capitalize each hyphen-separated part. */
export const kebabToPascal = (kebab: string): string =>
  kebab
    .split('-')
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join('');

const BRACKET_PAIRS: Record<string, string> = {
  '(': ')',
  '<': '>',
  '[': ']',
  '{': '}',
};
const CLOSERS = new Set(Object.values(BRACKET_PAIRS));

/**
 * Split a `--props` value on prop-separating commas only. A comma at bracket
 * depth 0 separates props; a comma inside a bracket pair (`<>`, `()`, `[]`,
 * `{}`) belongs to a comma-bearing type (`Record<string, unknown>`,
 * `(id: string, ev: Event) => void`, a tuple `[string, number]`) and is kept
 * intact inside its segment.
 */
const splitTopLevelCommas = (raw: string): string[] => {
  const segments: string[] = [];
  let depth = 0;
  let current = '';

  for (const char of raw) {
    if (char in BRACKET_PAIRS) {
      depth += 1;
    } else if (CLOSERS.has(char) && depth > 0) {
      depth -= 1;
    }

    if (char === ',' && depth === 0) {
      segments.push(current);
      current = '';
    } else {
      current += char;
    }
  }

  segments.push(current);

  return segments;
};

export type FlagParseResult = FlagParseFailure | FlagParseSuccess;

export type PropertyEntry = {
  name: string;
  type: string;
};

type FlagParseFailure = {
  message: string;
  ok: false;
};

type FlagParseSuccess = {
  flags: ParsedFlags;
  ok: true;
};

type ParsedFlags = {
  json: boolean;
  name: string;
  parent: string;
  props: PropertyEntry[];
};

// Splits on the first `:` rather than a single regex (avoids a `\s*`
// immediately preceding a `.+` catch-all, an overlapping-quantifier shape
// flagged by sonarjs/super-linear-regex).
const parsePropertyEntry = (entry: string): null | PropertyEntry => {
  const colonIndex = entry.indexOf(':');

  if (colonIndex === -1) return null;

  const name = entry.slice(0, colonIndex).trim();
  const type = entry.slice(colonIndex + 1).trim();

  if (!PROP_NAME_PATTERN.test(name) || type === '') return null;

  return {name, type};
};

const parseProps = (raw: string): FlagParseResult => {
  const segments = splitTopLevelCommas(raw);

  const entries = segments.flatMap((entry) => {
    const trimmed = entry.trim();

    return trimmed.length > 0 ? [trimmed] : [];
  });

  if (entries.length === 0) {
    return {
      message: '--props requires at least one name:type entry',
      ok: false,
    };
  }

  const props: PropertyEntry[] = [];

  for (const entry of entries) {
    const parsedEntry = parsePropertyEntry(entry);

    if (parsedEntry === null) {
      return {
        message: `--props entry must be name:type (got: "${entry}")`,
        ok: false,
      };
    }

    props.push(parsedEntry);
  }

  return {
    flags: {
      json: false,
      name: '',
      parent: '',
      props,
    },
    ok: true,
  };
};

type ParentFlagResult =
  {message: string; ok: false} | {ok: true; parent: string};

const parseParentFlag = (
  argv: readonly string[],
  index: number
): ParentFlagResult => {
  const parsedValue = takeNonFlagValue(argv, index + 1, '--parent');

  if (!parsedValue.ok) return parsedValue;

  return {ok: true, parent: parsedValue.value};
};

type PropsFlagResult =
  {message: string; ok: false} | {ok: true; props: PropertyEntry[]};

const parsePropsFlag = (
  argv: readonly string[],
  index: number
): PropsFlagResult => {
  const parsedValue = takeNonFlagValue(argv, index + 1, '--props');

  if (!parsedValue.ok) return parsedValue;

  const parsed = parseProps(parsedValue.value);

  if (!parsed.ok) return parsed;

  return {ok: true, props: parsed.flags.props};
};

type ApplyTokenResult = FlagParseFailure | {consumed: number};

type FlagsState = {
  json: boolean;
  name: string | undefined;
  parent: string;
  props: PropertyEntry[];
};

// One token's worth of dispatch, extracted so `parseFlags`'s own loop stays
// a flat dispatch table (kept `parseFlags`'s cognitive complexity under the
// frozen limit). `consumed` is how many EXTRA argv slots this token ate
// (its value, for flags that take one); the caller folds it into the loop
// counter via `+=`, matching the accepted `index += 1` idiom (a plain
// reassignment trips sonarjs/updated-loop-counter).
const applyToken = (
  argv: readonly string[],
  index: number,
  state: FlagsState
): ApplyTokenResult => {
  const token = argv[index];

  if (token === undefined) {
    return {message: 'unexpected end of arguments', ok: false};
  }

  if (token === '--no-story') {
    return {message: NO_STORY_MESSAGE, ok: false};
  }

  if (token === '--json') {
    state.json = true;

    return {consumed: 0};
  }

  if (token === '--parent') {
    const result = parseParentFlag(argv, index);

    if (!result.ok) return result;
    state.parent = result.parent;

    return {consumed: 1};
  }

  if (token === '--props') {
    const result = parsePropsFlag(argv, index);

    if (!result.ok) return result;
    state.props = result.props;

    return {consumed: 1};
  }

  if (token.startsWith('--')) {
    return {message: `unknown flag: ${token}`, ok: false};
  }

  if (state.name === undefined) {
    state.name = token;

    return {consumed: 0};
  }

  return {message: `unexpected positional argument: ${token}`, ok: false};
};

export const parseFlags = (argv: readonly string[]): FlagParseResult => {
  const state: FlagsState = {
    json: false,
    name: undefined,
    parent: COMPONENTS_DEFAULT_PARENT,
    props: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const result = applyToken(argv, index, state);

    if ('consumed' in result) {
      index += result.consumed;
    } else {
      return result;
    }
  }

  const {json, name, parent, props} = state;

  if (name === undefined) {
    return {message: 'component name is required', ok: false};
  }

  const isKebab = KEBAB_CASE_PATTERN.test(name);

  if (!isKebab && !PASCAL_CASE_PATTERN.test(name)) {
    return {
      message: `component name must be ${NAME_FORMS_MESSAGE} (got: "${name}")`,
      ok: false,
    };
  }

  // A kebab name round-trips only when lodash splits it where the author did.
  // lodash splits digit runs, so `heading2` exports `Heading2` and the
  // linter expects the folder `heading-2`: refuse rather than write a folder
  // the linter rejects.
  if (isKebab && toKebabCase(kebabToPascal(name)) !== name) {
    return {
      message: `component folder for "${name}" must be "${toKebabCase(kebabToPascal(name))}" (the folder the linter expects for export ${kebabToPascal(name)}); pass that name instead`,
      ok: false,
    };
  }

  return {
    flags: {
      json,
      name,
      parent,
      props,
    },
    ok: true,
  };
};
