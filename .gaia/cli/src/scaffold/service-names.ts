export type DerivedNames = {
  /** kebab-case service name (input) */
  name: string;
  /** ALL_CAPS prefix for URL constants (`USER_SETTINGS`) */
  NAME_UPPER: string;
  /** PascalCase plural type/identifier (`UserSettings`) */
  Plural: string;
  /** camelCase plural identifier / collection name (`userSettings`) */
  plural: string;
  /** PascalCase singular type (`UserSetting`) */
  Singular: string;
  /** camelCase singular schema-name root (`userSetting`) */
  singular: string;
};

/** kebab → PascalCase. `user-settings` → `UserSettings`. */
export const toPascal = (kebab: string): string =>
  kebab
    .split('-')
    .flatMap((part) =>
      part.length > 0 ? [part.charAt(0).toUpperCase() + part.slice(1)] : []
    )
    .join('');

/** kebab → camelCase. `user-settings` → `userSettings`. */
export const toCamel = (kebab: string): string => {
  const pascal = toPascal(kebab);

  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
};

const toUpperConst = (kebab: string): string =>
  kebab.toUpperCase().replaceAll('-', '_');

const singularize = (kebab: string): string => {
  // Trivial English plural-stripping. Sufficient for the canonical cases
  // (`projects` → `project`, `users` → `user`, `categories` → `category`,
  // `addresses` → `address`). Edge cases (irregular plurals) fall back to the
  // input. Service names are caller-controlled; nothing here is correctness
  // critical.
  if (kebab.endsWith('ies') && kebab.length > 3) {
    return `${kebab.slice(0, -3)}y`;
  }

  if (kebab.endsWith('sses')) {
    return kebab.slice(0, -2);
  }

  if (
    kebab.endsWith('xes') ||
    kebab.endsWith('ches') ||
    kebab.endsWith('shes')
  ) {
    return kebab.slice(0, -2);
  }

  if (kebab.endsWith('s') && !kebab.endsWith('ss')) {
    return kebab.slice(0, -1);
  }

  return kebab;
};

export const deriveNames = (name: string): DerivedNames => {
  const singularKebab = singularize(name);

  return {
    name,
    NAME_UPPER: toUpperConst(name),
    Plural: toPascal(name),
    plural: toCamel(name),
    Singular: toPascal(singularKebab),
    singular: toCamel(singularKebab),
  };
};

// Field rendering

/** A camelCase field name as the snake_case key the server sees on the wire. */
export const camelToSnake = (camel: string): string =>
  camel.replaceAll(/[A-Z]/gu, (match) => `_${match.toLowerCase()}`);
