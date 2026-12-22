import {RouterContextProvider} from 'react-router';
import {describe, expect, test} from 'vitest';
import {action} from '~/routes/resources.theme-switch';

const runAction = async (fields: {theme?: string}) => {
  const url = new URL('http://localhost/resources/theme-switch');
  const request = new Request(url, {
    body: new URLSearchParams(fields),
    method: 'POST',
  });

  return action({
    context: new RouterContextProvider(),
    params: {},
    pattern: '/resources/theme-switch',
    request,
    url,
  });
};

describe('theme-switch action', () => {
  test.each([
    {cookie: /^__theme=dark;/, theme: 'dark'},
    {cookie: /^__theme=light;/, theme: 'light'},
    // `system` expires the cookie so the OS color scheme decides again
    {cookie: /^__theme=;.*Max-Age=-1/i, theme: 'system'},
  ])(
    'a $theme submission succeeds and sets the theme cookie',
    async ({cookie, theme}) => {
      const response = await runAction({theme});

      expect(response.data.result).toBe('success');
      expect(new Headers(response.init?.headers).get('set-cookie')).toMatch(
        cookie
      );
    }
  );

  test.each([
    {fields: {theme: 'sepia'}, label: 'an unknown theme'},
    {fields: {}, label: 'a missing theme'},
  ])('$label is refused with a 400 and no cookie', async ({fields}) => {
    const response = await runAction(fields);

    expect(response.init?.status).toBe(400);
    expect(response.data.result).toBe('error');
    expect(new Headers(response.init?.headers).get('set-cookie')).toBeNull();
  });
});
