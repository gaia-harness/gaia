import {RouterContextProvider} from 'react-router';
import {describe, expect, test} from 'vitest';
import {i18nextMiddleware} from '~/middleware/i18next';
import {loader} from '~/root';

const readSetLanguageCookie = async (cookie?: string) => {
  const url = new URL('http://localhost/');
  const request = new Request(url, {
    headers: cookie ? {Cookie: cookie} : {},
  });
  const context = new RouterContextProvider();
  const args = {context, params: {}, pattern: '/', request, url};

  let headers = new Headers();

  await i18nextMiddleware(args, async () => {
    const result = await loader(args);
    headers = new Headers(result.init?.headers);

    return new Response();
  });

  return headers
    .getSetCookie()
    .find((setCookie) => setCookie.startsWith('lng='));
};

describe('root loader language cookie', () => {
  test('writes the cookie only when it does not already hold the language', async () => {
    const written = await readSetLanguageCookie();

    expect(written).toBeDefined();
    await expect(
      readSetLanguageCookie(written?.split(';', 1)[0])
    ).resolves.toBeUndefined();
  });
});
