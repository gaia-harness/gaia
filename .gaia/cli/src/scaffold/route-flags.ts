export type ParsedFlags = {
  action: boolean;
  data: null | string;
  dryRun: boolean;
  group: null | string;
  i18n: boolean;
  json: boolean;
  layer: null | string;
  loader: boolean;
  service: null | string;
  shape: null | string;
};

const VALUE_FLAGS = {
  '--data': 'data',
  '--group': 'group',
  '--layer': 'layer',
  '--service': 'service',
  '--shape': 'shape',
} as const;

const isValueFlag = (flag: string): flag is keyof typeof VALUE_FLAGS =>
  Object.hasOwn(VALUE_FLAGS, flag);

export const parseFlags = (rest: readonly string[]): null | ParsedFlags => {
  const flags: ParsedFlags = {
    action: false,
    data: null,
    dryRun: false,
    group: null,
    i18n: false,
    json: false,
    layer: null,
    loader: false,
    service: null,
    shape: null,
  };

  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index] ?? '';

    if (isValueFlag(flag)) {
      const value = rest.at(index + 1);

      if (value === undefined) return null;
      flags[VALUE_FLAGS[flag]] = value;
      index += 1;
    } else if (flag === '--loader') {
      flags.loader = true;
    } else if (flag === '--action') {
      flags.action = true;
    } else if (flag === '--i18n') {
      flags.i18n = true;
    } else if (flag === '--dry-run') {
      flags.dryRun = true;
    } else if (flag === '--json') {
      flags.json = true;
    } else {
      return null;
    }
  }

  return flags;
};
