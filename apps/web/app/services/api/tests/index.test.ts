import {delay} from 'msw';
import {http, HttpResponse} from 'msw/http';
import {afterEach, describe, expect, expectTypeOf, test} from 'vitest';
import {z} from 'zod';
import {createServer} from 'node:http';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {create} from '..';
// eslint-disable-next-line no-restricted-imports -- the service layer's request tests register per-test MSW handlers on the suite's node server
import {server} from '../../../../test/test.server';
import {attempt} from '../helpers';

const ORIGIN_A = 'https://api-a.test';
const ORIGIN_B = 'https://api-b.test';

const itemSchema = z.object({displayName: z.string()});
const envelopeSchema = z.object({data: itemSchema});

const originalApiUrl = process.env.API_URL;

let socketServer: Server | undefined;

// A real socket: the headers go out, then the body drops, never ends, or runs
// over the size limit, so the error comes from a real read, not a mock.
const startSocketServer = async (
  behavior: 'drop' | 'oversized' | 'stall',
  status = 200
): Promise<void> => {
  const startedServer = createServer((_request, response) => {
    if (behavior === 'oversized') {
      response.writeHead(status, {'Content-Type': 'application/json'});
      response.end(`"${'x'.repeat(100)}"`);

      return;
    }

    response.writeHead(status, {
      'Content-Length': '100',
      'Content-Type': 'application/json',
    });
    response.write('{"data"');

    if (behavior === 'drop') {
      setTimeout(() => response.destroy(), 20);
    }
  });
  socketServer = startedServer;
  await new Promise<void>((resolve) => {
    startedServer.listen(0, '127.0.0.1', resolve);
  });
  process.env.API_URL = `http://127.0.0.1:${(startedServer.address() as AddressInfo).port}`;
};

const registerMockHandler =
  (handler: ReturnType<typeof http.get>) => (): void => {
    process.env.API_URL = ORIGIN_A;
    server.use(handler);
  };

const arrangeSocketServer =
  (behavior: 'drop' | 'oversized' | 'stall', status?: number) =>
  async (): Promise<void> =>
    startSocketServer(behavior, status);

const networkFailure = {
  isNetworkFailure: true,
  status: 503,
  statusText: 'Network error',
};

const timedOut = {
  isNetworkFailure: true,
  status: 504,
  statusText: 'Request timed out',
};

const resolvesAs = (error: object) => (attemptOutcome: unknown) => {
  expect(attemptOutcome).toEqual([error, undefined]);
};

afterEach(async () => {
  process.env.API_URL = originalApiUrl;

  if (socketServer) {
    socketServer.closeAllConnections();
    const closingServer = socketServer;
    socketServer = undefined;
    await new Promise((resolve) => {
      closingServer.close(resolve);
    });
  }
});

describe('create', () => {
  test('resolves the schema output for a valid envelope', async () => {
    process.env.API_URL = ORIGIN_A;
    server.use(
      http.get(`${ORIGIN_A}/items`, () =>
        HttpResponse.json({data: {displayName: 'x'}})
      )
    );

    const request = create();
    const parsedEnvelope = await request('items', {schema: envelopeSchema});

    expect(parsedEnvelope).toEqual({data: {displayName: 'x'}});
    expectTypeOf(parsedEnvelope).toEqualTypeOf<{data: {displayName: string}}>();
  });

  test.each(
    [
      {
        arrange: registerMockHandler(
          http.get(`${ORIGIN_A}/items`, () =>
            HttpResponse.json({data: {nope: 1}})
          )
        ),
        check: resolvesAs({
          status: 500,
          statusText: 'Response failed schema validation',
        }),
        name: 'a 200 body that violates the schema is a 500',
        request: async () => create()('items', {schema: envelopeSchema}),
      },
      ...[
        {layer: 'the default layer', options: {}},
        {
          layer: 'a layer with its own parseJson',
          options: {parseJson: (text: string): unknown => JSON.parse(text)},
        },
      ].map(({layer, options}) => ({
        arrange: registerMockHandler(
          http.get(`${ORIGIN_A}/items`, () =>
            HttpResponse.html('<html>secret-body</html>')
          )
        ),
        check: resolvesAs({
          status: 500,
          statusText: 'Response is not valid JSON',
        }),
        name: `a 200 HTML body on ${layer} is a 500 with a constant statusText`,
        request: async () => create(options)('items', {schema: envelopeSchema}),
      })),
      {
        arrange: registerMockHandler(
          http.get(`${ORIGIN_A}/items`, () => HttpResponse.error())
        ),
        check: resolvesAs(networkFailure),
        name: 'a network failure is a 503',
        request: async () => create()('items', {retry: 0}),
      },
      {
        arrange: registerMockHandler(
          http.get(`${ORIGIN_A}/items`, async () => {
            await delay(200);

            return HttpResponse.json({data: {displayName: 'x'}});
          })
        ),
        check: resolvesAs(timedOut),
        name: 'a timeout is a 504',
        request: async () =>
          create()('items', {retry: 0, schema: envelopeSchema, timeout: 20}),
      },
      {
        arrange: arrangeSocketServer('drop'),
        check: resolvesAs(networkFailure),
        name: 'a schema-less body that drops is a 503',
        request: async () => create()('items', {retry: 0}),
      },
      {
        arrange: arrangeSocketServer('stall'),
        check: resolvesAs(timedOut),
        name: 'a schema-less body that stalls is a 504',
        request: async () => create()('items', {retry: 0, timeout: 150}),
      },
      {
        arrange: arrangeSocketServer('stall'),
        check: resolvesAs(timedOut),
        name: 'a body that stalls with a schema is a 504',
        request: async () =>
          create()('items', {
            retry: 0,
            schema: z.null(),
            timeout: 150,
          }),
      },
      {
        arrange: arrangeSocketServer('drop'),
        check: resolvesAs(networkFailure),
        name: 'a body that drops is a 503',
        request: async () =>
          create()('items', {
            retry: 0,
            schema: z.null(),
          }),
      },
      {
        arrange: arrangeSocketServer('drop', 404),
        check: (attemptOutcome: unknown) => {
          const [error] = attemptOutcome as [object, undefined];

          expect(error).toMatchObject({status: 404});
          expect(error).not.toHaveProperty('isNetworkFailure');
        },
        name: 'a 404 whose body drops keeps its status',
        request: async () =>
          create()('items', {
            retry: 0,
            schema: z.null(),
          }),
      },
    ].map((row) => [row.name, row] as const)
  )(
    'a failed request resolves through attempt with its mapped status: %s',
    async (_name, {arrange, check, request}) => {
      await arrange();

      check(await attempt(async () => request()));
    }
  );

  test.each(
    [
      {
        arrange: (): void => {
          process.env.API_URL = ORIGIN_A;
        },
        errorName: 'AbortError',
        name: 'a cancelled request',
        request: async () =>
          create()('items', {retry: 0, signal: AbortSignal.abort()}),
      },
      {
        arrange: registerMockHandler(
          http.get(`${ORIGIN_A}/items`, () => HttpResponse.json('x'))
        ),
        errorName: 'SyntaxError',
        name: 'a schema that throws a SyntaxError',
        request: async () =>
          create()('items', {
            schema: z.string().transform((): string => {
              throw new SyntaxError('programming error');
            }),
          }),
      },
      {
        arrange: arrangeSocketServer('oversized'),
        errorName: 'ResponseSizeError',
        name: 'a body over maxResponseSize',
        request: async () =>
          create()('items', {
            maxResponseSize: 10,
            retry: 0,
            schema: z.null(),
          }),
      },
      {
        arrange: arrangeSocketServer('stall'),
        errorName: 'TimeoutError',
        name: 'a body read cancelled',
        request: async () =>
          create()('items', {
            retry: 0,
            schema: z.null(),
            signal: AbortSignal.timeout(50),
          }),
      },
    ].map((row) => [row.name, row] as const)
  )(
    'a cancellation, an oversized read or a programming error rejects through attempt: %s',
    async (_name, {arrange, errorName, request}) => {
      await arrange();

      await expect(attempt(async () => request())).rejects.toMatchObject({
        name: errorName,
      });
    }
  );

  test.each(
    [
      {
        expected: undefined,
        handler: http.delete(
          `${ORIGIN_A}/items/1`,
          () => new HttpResponse(null, {status: 204})
        ),
        name: 'a 204 without a schema resolves undefined',
        request: async () => create()('items/1', {method: 'delete'}),
      },
      {
        expected: undefined,
        handler: http.get(
          `${ORIGIN_A}/items`,
          () => new HttpResponse(null, {status: 200})
        ),
        name: 'an empty 2xx body parses to undefined',
        request: async () =>
          create()('items', {
            schema: z.undefined(),
          }),
      },
    ].map((row) => [row.name, row] as const)
  )(
    'an empty success body resolves undefined: %s',
    async (_name, {expected, handler, request}) => {
      process.env.API_URL = ORIGIN_A;
      server.use(handler);

      await expect(request()).resolves.toBe(expected);
    }
  );

  test('searchParams join a query string already in the uri', async () => {
    process.env.API_URL = ORIGIN_A;
    let observedSearch: string | undefined;
    server.use(
      http.get(`${ORIGIN_A}/items`, ({request}) => {
        observedSearch = new URL(request.url).search;

        return HttpResponse.json({});
      })
    );

    await create()('items?sort=name', {
      searchParams: {page: 2, query: undefined},
    });

    expect(observedSearch).toBe('?sort=name&page=2');
  });

  test('resolves the base URL on every request', async () => {
    const observed: string[] = [];
    server.use(
      http.get(`${ORIGIN_A}/items`, ({request}) => {
        observed.push(request.url);

        return HttpResponse.json({data: {displayName: 'a'}});
      }),
      http.get(`${ORIGIN_B}/items`, ({request}) => {
        observed.push(request.url);

        return HttpResponse.json({data: {displayName: 'b'}});
      })
    );

    const request = create();

    process.env.API_URL = ORIGIN_A;
    await request('items', {schema: envelopeSchema});
    process.env.API_URL = ORIGIN_B;
    await request('items', {schema: envelopeSchema});

    expect(observed).toHaveLength(2);
    expect(observed[0]).toMatch(new RegExp(`^${ORIGIN_A}`));
    expect(observed[1]).toMatch(new RegExp(`^${ORIGIN_B}`));
  });
});
