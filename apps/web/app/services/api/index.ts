import ky from 'ky';
import type {Options, StandardSchemaV1, StandardSchemaV1InferOutput} from 'ky';
import {
  buildRequestHeaders,
  getBaseUrl,
  getParseJson,
  setPathParams,
} from './utils';
import type {PathParams} from './utils';

export type RequestFunction = {
  <S extends StandardSchemaV1>(
    uri: string,
    options: RequestOptions & {schema: S}
  ): Promise<StandardSchemaV1InferOutput<S>>;
  (uri: string, options?: RequestOptions & {schema?: undefined}): Promise<void>;
};

type RequestOptions = Options & {
  pathParams?: PathParams;
  token?: string;
};

export const create = ({
  parseJson,
  prefix,
  ...layerOptions
}: Options = {}): RequestFunction => {
  const kyInstance = ky.create(layerOptions);

  const request = async (
    uri: string,
    {
      pathParams,
      schema,
      token,
      ...options
    }: RequestOptions & {schema?: StandardSchemaV1} = {}
  ): Promise<unknown> => {
    const response = kyInstance(setPathParams(uri, pathParams), {
      ...options,
      headers: buildRequestHeaders(options.headers, token),
      parseJson: getParseJson(options.parseJson ?? parseJson),
      // Resolved per request: the base URL is unknown at module import.
      prefix: options.prefix ?? prefix ?? (getBaseUrl() || '/'),
    });

    if (schema) {
      return response.json(schema);
    }

    // Read the body even though it is discarded: on Node, an unread body keeps
    // its connection out of the keep-alive pool until garbage collection.
    await response.arrayBuffer();
  };

  return request as RequestFunction;
};
