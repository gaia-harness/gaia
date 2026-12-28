import {expect, test} from 'vitest';
import routes from '~/routes';

type RouteEntry = Awaited<typeof routes>[number];
type RouteModule = {default?: unknown; ErrorBoundary?: unknown};

// All of `app/` and each script extension: the route config can name any file.
const modules = import.meta.glob<RouteModule>(
  '../app/**/*.{js,jsx,mjs,ts,tsx,mts}'
);

const loadRouteModule = async (file: string): Promise<RouteModule> => {
  const path = `../app/${file}`;

  if (!(path in modules)) {
    throw new Error(`No module found for the route file app/${file}`);
  }

  return modules[path]();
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
