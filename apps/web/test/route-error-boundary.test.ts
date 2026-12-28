import {expect, test} from 'vitest';
import routes from '~/routes';

type RouteEntry = Awaited<typeof routes>[number];
type RouteModule = {default?: unknown; ErrorBoundary?: unknown};

const modules = import.meta.glob<RouteModule>('../app/routes/**/*.{ts,tsx}');

const findUnprotectedPages = async (
  entries: RouteEntry[],
  isParentSafe = false
): Promise<string[]> => {
  const files = await Promise.all(
    entries.map(async ({children = [], file}) => {
      const module = await modules[`../app/${file}`]();
      const isSafe = isParentSafe || module.ErrorBoundary !== undefined;

      if (children.length > 0) return findUnprotectedPages(children, isSafe);

      return module.default === undefined || isSafe ? [] : [file];
    })
  );

  return files.flat();
};

test('every page has an error page in its layout', async () => {
  expect(
    await findUnprotectedPages(await routes),
    'Add `export const ErrorBoundary = RouteError;` to the layout route of each page listed'
  ).toEqual([]);
});
