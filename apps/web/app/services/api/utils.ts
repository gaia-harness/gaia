import type {Options} from 'ky';

type ParseJson = NonNullable<Options['parseJson']>;

/** A response body that is not valid JSON. */
export class InvalidJsonError extends Error {
  override name = 'InvalidJsonError';
}

// Ky hands an empty body to any parseJson it is given, where without one it
// reads the body as undefined, so this parser does the same.
const parseBody: ParseJson = (text) =>
  text === '' ? undefined : (JSON.parse(text) as unknown);

// Only the parse is wrapped, so a SyntaxError from a hook or a schema stays a
// programming error.
export const getParseJson =
  (parseJson: ParseJson = parseBody): ParseJson =>
  async (text, context) => {
    try {
      return await parseJson(text, context);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new InvalidJsonError('Response is not valid JSON', {
          cause: error,
        });
      }

      throw error;
    }
  };

/** Values substituted into a path's `:name` placeholders. */
export type PathParams = Record<string, number | string>;

// Each rejected value sends the request to a different path: URL parsing
// resolves `.` and `..` segments, percent-encoded or not, and an empty
// segment collapses `items/:id` into the collection path `items/`.
const encodePathParam = (value: number | string): string => {
  const segment = String(value);

  if (segment === '') {
    throw new TypeError('Path param cannot be empty');
  }

  if (segment === '.' || segment === '..') {
    throw new TypeError(`Path param cannot be a dot segment: "${segment}"`);
  }

  return encodeURIComponent(segment);
};

// One pass over the placeholders, so a key that prefixes another (`:user`
// and `:userId`) cannot rewrite part of the longer one.
export const setPathParams = (url: string, pathParams?: PathParams): string =>
  pathParams ?
    url.replaceAll(/:(\w+)/g, (placeholder, key: string) =>
      Object.hasOwn(pathParams, key) ?
        encodePathParam(pathParams[key])
      : placeholder
    )
  : url;

export const getBaseUrl = (): string => {
  // server api call; API_URL is validated at startup in env.server
  if (typeof window === 'undefined') return process.env.API_URL ?? '';

  // client api call; window.process is injected by the root loader and absent
  // in some browser contexts, though the global Window type declares it
  const injectedProcess = (window as Partial<Pick<Window, 'process'>>).process;

  return injectedProcess?.env.API_URL ?? '';
};

// Merges the per-request token onto caller-supplied headers; never stored module-side to prevent SSR token cross-contamination.
export const buildRequestHeaders = (
  headers: Options['headers'],
  token?: string
): Headers => {
  const merged = new Headers(headers as HeadersInit | undefined);

  if (token) {
    merged.set('Authorization', `Bearer ${token}`);
  }

  return merged;
};
