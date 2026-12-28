import {expect, test} from 'vitest';
import routes from '~/routes';

type RouteEntry = Awaited<typeof routes>[number];
type RouteModule = {default?: unknown; ErrorBoundary?: unknown};

// A pattern no wider than the routes: knip counts every file it matches as used.
const routeModules = import.meta.glob<RouteModule>(
  '../app/routes/**/*.{ts,tsx}'
);

const loadRouteModule = async (file: string): Promise<RouteModule> => {
  const load = routeModules[`../app/${file}`] as
    (() => Promise<RouteModule>) | undefined;

  if (!load) {
    throw new Error(
      `No route file at app/${file}. This test finds the ones under app/routes; add the folder to its pattern if yours is elsewhere`
    );
  }

  return load();
};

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
