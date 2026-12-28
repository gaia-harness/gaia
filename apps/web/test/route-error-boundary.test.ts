import {expect, test} from 'vitest';
import routes from '~/routes';

type RouteEntry = Awaited<typeof routes>[number];
type RouteModule = {default?: unknown; ErrorBoundary?: unknown};

// Not `import.meta.glob`: knip would count every file it matches as used.
const loadRouteModule = async (file: string): Promise<RouteModule> =>
  (await import(/* @vite-ignore */ `../app/${file}`)) as RouteModule;

const findUnprotectedPages = async (
  entries: RouteEntry[],
  isParentSafe = false
): Promise<string[]> => {
  const files = await Promise.all(
    entries.map(async ({children = [], file}) => {
      const module = await loadRouteModule(file);
      const isSafe = isParentSafe || module.ErrorBoundary !== undefined;
      const unsafeFiles = module.default === undefined || isSafe ? [] : [file];

      return [
        ...unsafeFiles,
        ...(await findUnprotectedPages(children, isSafe)),
      ];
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
