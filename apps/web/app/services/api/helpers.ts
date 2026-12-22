import {
  HTTPError,
  isNetworkError,
  isTimeoutError,
  SchemaValidationError,
} from 'ky';
import {ZodError} from 'zod';
import {tryCatch} from '~/utils/function';
import {InvalidJsonError} from './utils';

type ApiError = {
  /** No full response arrived, so whether the API acted on the request is unknown. */
  isNetworkFailure?: true;
  status: number;
  statusText: string;
};

// A caller may pass status to `new Response`, which throws a RangeError on 0, so
// a network failure carries a real status. The text is constant because
// statusText reaches the client and Ky's own message contains the request URL.
const NETWORK_FAILURE: ApiError = {
  isNetworkFailure: true,
  status: 503,
  statusText: 'Network error',
};

const TIMEOUT_FAILURE: ApiError = {
  isNetworkFailure: true,
  status: 504,
  statusText: 'Request timed out',
};

const isHTTPError = (error: unknown): error is HTTPError =>
  error instanceof HTTPError;

const handleHTTPError = (error: HTTPError): ApiError => ({
  status: error.response.status,
  statusText: error.response.statusText,
});

const isSchemaValidationError = (
  error: unknown
): error is SchemaValidationError => error instanceof SchemaValidationError;

// The detail can echo response data, so it is logged on the server only and
// never placed in statusText, which reaches the client.
const handleInvalidBody = (statusText: string, detail: unknown): ApiError => {
  if (typeof window === 'undefined') {
    // eslint-disable-next-line no-console -- the detail is logged on the server only
    console.error(statusText, detail);
  }

  return {status: 500, statusText};
};

const isZodError = (error: unknown): error is ZodError =>
  error instanceof ZodError;

const handleResponseError = (error: unknown): ApiError => {
  if (isHTTPError(error)) {
    return handleHTTPError(error);
  }

  if (isSchemaValidationError(error) || isZodError(error)) {
    return handleInvalidBody('Response failed schema validation', error.issues);
  }

  if (error instanceof InvalidJsonError) {
    return handleInvalidBody(error.message, error.cause);
  }

  if (isNetworkError(error)) {
    return NETWORK_FAILURE;
  }

  if (isTimeoutError(error)) {
    return TIMEOUT_FAILURE;
  }

  // A cancellation or a programming error is no API failure, so it propagates.
  if (error instanceof Error) {
    throw error;
  }

  return {status: 500, statusText: 'Unknown error'};
};

type AttemptError = [error: ApiError, result: undefined];
type AttemptResult<T> = AttemptError | AttemptSuccess<T>;
type AttemptSuccess<T> = [error: undefined, result: T];

export const attempt = async <T>(
  operation: () => Promise<T>
): Promise<AttemptResult<T>> => {
  const [error, result] = await tryCatch(operation);

  if (error !== undefined) {
    return [handleResponseError(error), undefined];
  }

  return [undefined, result];
};
