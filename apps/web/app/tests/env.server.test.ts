import {parse} from 'dotenv';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {readFileSync} from 'node:fs';

// `.env.example` need not list these: the local runtime always sets
// `npm_package_version` (`pnpm`, or `server.ts` in the Docker image) and
// `NODE_ENV` (`react-router`, or `server.ts` in production), and `COMMIT_SHA` is
// optional and set only by CI. A required key is never exempt because CI
// supplies it.
const suppliedByRuntime = new Set([
  'COMMIT_SHA',
  'NODE_ENV',
  'npm_package_version',
]);

const importFailureMessage = async (): Promise<string | undefined> => {
  vi.resetModules();

  return import('~/env.server').then(
    () => undefined,
    (error: Error) => error.message
  );
};

const refusal = 'SESSION_SECRET must be at least 32 characters in production';

describe('env.server', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test.each([
    {
      check: (message: string | undefined) => {
        expect(message).toContain(refusal);
      },
      length: 31,
      outcome: 'refused',
    },
    {
      check: (message: string | undefined) => {
        expect(message).toBeUndefined();
      },
      length: 32,
      outcome: 'accepted',
    },
  ])(
    'SESSION_SECRET length in production is refused below 32 and accepted at 32: a $length-character secret is $outcome',
    async ({check, length}) => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('SESSION_SECRET', 'x'.repeat(length));

      check(await importFailureMessage());
    }
  );

  test('a short production SESSION_SECRET reports beside another invalid variable', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('SESSION_SECRET', 'short');
    vi.stubEnv('API_URL', undefined);

    const message = await importFailureMessage();

    expect(message).toContain(refusal);
    expect(message).toContain('API_URL');
  });

  test('.env.example lists every variable the schema validates', async () => {
    vi.stubEnv('API_URL', 'http://localhost/');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('npm_package_version', '0.0.0');
    vi.stubEnv('SESSION_SECRET', 'local');
    vi.stubEnv('SITE_URL', 'http://localhost');
    vi.resetModules();
    const {environmentVariableNames} = await import('~/env.server');
    const example = readFileSync(
      new URL('../../.env.example', import.meta.url),
      'utf8'
    );
    const listed = new Set(Object.keys(parse(example)));

    expect(
      [...suppliedByRuntime].filter(
        (key) => !environmentVariableNames.includes(key)
      ),
      'Remove each of these from suppliedByRuntime: the schema no longer has the key'
    ).toEqual([]);

    const missing = environmentVariableNames.filter(
      (key) => !suppliedByRuntime.has(key) && !listed.has(key)
    );

    expect(
      missing,
      `Add each of these to .env.example, with a comment where production needs a different value: ${missing.join(', ')}`
    ).toEqual([]);
  });
});
