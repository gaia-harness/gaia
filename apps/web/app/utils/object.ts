import {camelCase, snakeCase} from 'lodash-es';

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Strips Conform's `type`, an input attribute the Base UI checkbox root does not take. */
export const omitType = <Props extends {type?: unknown}>({
  type: _type,
  ...props
}: Props): Omit<Props, 'type'> => props;

export const convertCase = (
  transformKey: (text: string) => string,
  input: unknown
): unknown => {
  if (input === undefined) {
    return;
  }

  if (Array.isArray(input)) {
    return input.map((value: unknown) => convertCase(transformKey, value));
  }

  if (isObject(input)) {
    return Object.entries(input).reduce(
      (accumulated: Record<string, unknown>, [key, value]) => {
        if (Array.isArray(value)) {
          accumulated[transformKey(key)] = value.map<unknown>((arrayElement) =>
            convertCase(transformKey, arrayElement)
          );
        } else if (isObject(value)) {
          accumulated[transformKey(key)] = convertCase(transformKey, value);
        } else {
          accumulated[transformKey(key)] = value;
        }

        return accumulated;
      },
      {}
    );
  }

  return input;
};

export const toSnakeCase = <T = unknown>(input: unknown): T | undefined =>
  input === undefined ? undefined : (convertCase(snakeCase, input) as T);

export const toCamelCase = <T = unknown>(input: unknown): T | undefined =>
  input === undefined ? undefined : (convertCase(camelCase, input) as T);
