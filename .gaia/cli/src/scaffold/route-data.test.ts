import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest';
import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  expectNoRouteImports,
  ONE_LINE_RENDER,
  read,
  scaffold,
  setupSandbox,
  writeItemsService,
} from './route-fixture.js';
import type {Sandbox} from './route-fixture.js';
import {csf4Violations} from './story-shape-fixture.js';

/** The body of the exported const `name`, up to the next top-level close. */
const exportBody = (source: string, name: string): string => {
  const start = source.indexOf(`export const ${name} =`);

  expect(start).toBeGreaterThan(-1);

  const end = source.indexOf('\n};', start);

  expect(end).toBeGreaterThan(start);

  return source.slice(start, end);
};

type DataCase = {
  absent: readonly string[];
  data: 'client' | 'query' | 'server';
  dataRead: string;
  hasFallback: boolean;
  mutationCall: string;
  pagePath: readonly string[];
  present: readonly string[];
  routeFile: string;
  shape: 'detail' | 'list';
  shapeMarker: RegExp;
  storyHandler: string;
  storyStart: string;
};

const LIST = {
  mutationCall: 'createItem(submission.value)',
  pagePath: ['items'],
  routeFile: '_public.items.tsx',
  shape: 'list',
  shapeMarker: /<Link className="underline" to=\{`\/items\/\$\{item\.id\}`\}>/u,
  storyHandler: 'http.post(',
  storyStart: "path: '/',",
} as const;

const DETAIL = {
  mutationCall: 'updateItem(params.id, submission.value)',
  pagePath: ['items', 'id'],
  routeFile: '_public.items_.$id.tsx',
  shape: 'detail',
  shapeMarker: /defaultValue: item,/u,
  storyHandler: 'http.put(',
  storyStart: "initialEntry: '/items/1',",
} as const;

const SERVER = {
  absent: ['export const clientLoader', 'export const HydrateFallback'],
  data: 'server',
  dataRead: 'useLoaderData<LoaderData>()',
  hasFallback: false,
  present: ['export const loader', 'export const action'],
} as const;

const CLIENT = {
  absent: ['export const loader', 'export const clientAction'],
  data: 'client',
  dataRead: 'useLoaderData<LoaderData>()',
  hasFallback: true,
  present: [
    'export const clientLoader',
    'export const HydrateFallback',
    'export const action',
  ],
} as const;

const QUERY = {
  absent: ['export const loader', 'export const action ='],
  data: 'query',
  dataRead: 'useSuspenseQuery(',
  hasFallback: true,
  present: [
    'export const clientLoader',
    'export const HydrateFallback',
    'export const clientAction',
  ],
} as const;

const CASES: DataCase[] = [SERVER, CLIENT, QUERY].flatMap((variant) =>
  [LIST, DETAIL].map((shape) => ({...variant, ...shape}))
);

const scaffoldCase = (root: string, dataCase: DataCase): void => {
  const result = scaffold(root, [
    'items',
    '--group',
    '_public',
    '--data',
    dataCase.data,
    '--service',
    'items',
    '--shape',
    dataCase.shape,
    '--action',
  ]);

  expect(result.exit).toBe(0);
};

const pageDirOf = (root: string, dataCase: DataCase): string =>
  path.join(root, 'app', 'pages', ...dataCase.pagePath);

const routeOf = (root: string, dataCase: DataCase): string =>
  read(root, 'app', 'routes', dataCase.routeFile);

describe.each(CASES)('scaffold route --data: $data $shape', (dataCase) => {
  let sandbox: Sandbox;

  beforeAll(() => {
    sandbox = setupSandbox('gaia-route-data-');
    writeItemsService(sandbox.root, {queries: true, query: true});
    scaffoldCase(sandbox.root, dataCase);
  });

  afterAll(() => {
    sandbox.cleanup();
  });

  test('the route module exports its data functions and renders one line', () => {
    const route = routeOf(sandbox.root, dataCase);

    for (const exported of dataCase.present) {
      expect(route).toContain(exported);
    }

    for (const exported of dataCase.absent) {
      expect(route).not.toContain(exported);
    }

    expect(route).toMatch(ONE_LINE_RENDER);
    expect(route).not.toContain('useLoaderData');
    expect(route).not.toContain('useSuspenseQuery');
    expect(route).not.toContain('useState');
    expect(route).not.toContain('.hydrate');
  });

  test('the action validates and passes on only the parsed value', () => {
    const route = routeOf(sandbox.root, dataCase);

    expect(route).toContain("import {parseWithZod} from '@conform-to/zod/v4';");
    expect(route).toContain('schema: itemInputSchema');
    expect(route).toContain(`await ${dataCase.mutationCall};`);
    expect(route).toContain("return redirect('/items');");
  });

  test('the page reads the data and owns the head and form', () => {
    const pageDir = pageDirOf(sandbox.root, dataCase);
    const page = read(pageDir, 'page.tsx');

    expect(page).toContain(dataCase.dataRead);
    expect(page).toMatch(dataCase.shapeMarker);
    expect(page).toContain('<title>');
    expect(page).toContain('name="description"');
    expect(page).toContain('parseWithZod(formData, {schema: itemInputSchema})');
    expect(page).toContain('constraint: getZodConstraint(itemInputSchema)');
    expect(page).toContain('<ConformField field={fields.displayName}');
    expect(page).toContain("type: 'text'");
    expect(page).toContain("type: 'number'");
    expect(page).toContain('<Checkbox');
    expect(page).not.toContain('<FieldError');
    expect(page).not.toContain('fields.id');
    expect(
      existsSync(path.join(pageDir, 'hydrate-fallback', 'index.tsx'))
    ).toBe(dataCase.hasFallback);
    expectNoRouteImports(pageDir);
  });

  if (dataCase.hasFallback) {
    test('the hydrate fallback story is a CSF Next story with a test', () => {
      const story = read(
        pageDirOf(sandbox.root, dataCase),
        'hydrate-fallback',
        'tests',
        'index.stories.tsx'
      );

      expect(csf4Violations(story)).toEqual([]);
    });

    test('each story that shows the busy fallback skips the content wait', () => {
      const pageDir = pageDirOf(sandbox.root, dataCase);
      const skipsWait = 'parameters: {storyScan: {rendersBusy: true}},';

      expect(
        read(pageDir, 'hydrate-fallback', 'tests', 'index.stories.tsx')
      ).toContain(skipsWait);

      // Only the comparison story, which then awaits the loaded page itself.
      const [defaultStory, ...comparison] = read(
        pageDir,
        'tests',
        'page.stories.tsx'
      ).split(skipsWait);

      expect(defaultStory).toContain('export const Default');
      expect(comparison).toEqual([
        expect.stringMatching(
          /play: .*\n\s*await canvas\.findByRole\('main'\)/
        ),
      ]);
    });

    test("the hydrate fallback mirrors the page's data and the page story compares them", () => {
      const pageDir = pageDirOf(sandbox.root, dataCase);
      const fallback = read(pageDir, 'hydrate-fallback', 'index.tsx');
      const isList = dataCase.shape === 'list';

      expect(fallback).toContain(
        isList ?
          '<ul aria-hidden={true} className="flex flex-col gap-2" inert={true}>'
        : '<dt className="font-semibold">\n          <span className="skeleton">Display name</span>'
      );
      expect(fallback).toContain(
        '<span className="skeleton">{PLACEHOLDER_TEXT}</span>'
      );
      expect(read(pageDir, 'tests', 'page.stories.tsx')).toContain(
        isList ?
          'expect(layoutOf(placeholderRow)[0]).toBe(layoutOf(row)[0])'
        : 'expect(layoutOf(skeleton)).toEqual(layoutOf(content))'
      );
    });
  }

  test('the page story serves MSW data and checks the wire body', () => {
    const story = read(
      pageDirOf(sandbox.root, dataCase),
      'tests',
      'page.stories.tsx'
    );

    expect(story).toContain("from 'msw/http'");
    expect(story).not.toContain("from 'msw';");
    expect(csf4Violations(story)).toEqual([]);
    expect(story).toContain('beforeEach: ({msw}) => {');
    expect(story).toContain('msw.use(');
    expect(story).not.toMatch(/parameters: \{\s*msw/);
    expect(story).not.toContain('handlers: [');
    expect(story).toContain('stubs.reactRouter({');
    expect(story).toContain("destinations: ['/items'],");
    expect(story).toContain(dataCase.storyStart);
    expect(story).toContain(dataCase.storyHandler);
    expect(story).toContain('Default.test(');
    // Prettier rejects a doubled blank line between the tests and one at the end of the file.
    expect(story).not.toContain('\n'.repeat(3));
    expect(story.endsWith('\n\n')).toBe(false);
    expect(story).toContain('submittedBody = await request.json();');
    expect(story).toContain("await canvas.findByText('Navigated to /items')");
    // The wire carries the camelCase default keys, which the play checks the handler got.
    expect(story).toContain("displayName: 'Display name 2',");
  });

  if (dataCase.data === 'query') {
    test('clientLoader fills the cache and clientAction invalidates before redirecting', () => {
      const route = routeOf(sandbox.root, dataCase);
      const clientLoader = exportBody(route, 'clientLoader');
      const clientAction = exportBody(route, 'clientAction');
      const queryCall =
        dataCase.shape === 'list' ? 'itemsQuery()' : 'itemQuery(params.id)';

      expect(clientLoader).toContain(
        `await getQueryClient().query(${queryCall});`
      );
      expect(clientLoader).toContain('return null;');
      expect(clientAction).toContain(
        'await getQueryClient().invalidateQueries({queryKey: itemKeys.all});'
      );
      expect(clientAction.indexOf('invalidateQueries(')).toBeLessThan(
        clientAction.indexOf('redirect(')
      );
      expect(
        existsSync(path.join(pageDirOf(sandbox.root, dataCase), 'types.ts'))
      ).toBe(false);
    });
  } else {
    test('the loader data type lives in the page folder', () => {
      const route = routeOf(sandbox.root, dataCase);

      expect(route).toContain(
        `import type {LoaderData} from '~/pages/${dataCase.pagePath.join('/')}/types';`
      );
      expect(route).toContain('Promise<LoaderData>');
      expect(read(pageDirOf(sandbox.root, dataCase), 'types.ts')).toContain(
        dataCase.shape === 'list' ? 'items: Items;' : 'item: Item;'
      );
    });
  }
});

describe('scaffold route --data: other flag combinations', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = setupSandbox('gaia-route-data-');
    writeItemsService(sandbox.root, {queries: true, query: true});
  });

  afterEach(() => {
    sandbox.cleanup();
  });

  test('a variant without --action reads data but writes no form or mutation', () => {
    const result = scaffold(sandbox.root, [
      'items',
      '--group',
      '_session',
      '--data',
      'client',
      '--service',
      'items',
      '--shape',
      'list',
    ]);

    expect(result.exit).toBe(0);

    const route = read(sandbox.root, 'app', 'routes', '_session.items.tsx');
    const pageDir = path.join(sandbox.root, 'app', 'pages', 'items');

    expect(route).not.toContain('export const action');
    expect(route).not.toContain('parseWithZod');
    expect(read(pageDir, 'page.tsx')).not.toContain('useForm');
    expect(read(pageDir, 'tests', 'page.stories.tsx')).not.toContain(
      'submittedBody'
    );
  });

  test('--i18n on a detail route writes its own locale file and key', () => {
    const barrel = path.join(sandbox.root, 'app', 'languages', 'en', 'pages');

    mkdirSync(barrel, {recursive: true});
    writeFileSync(
      path.join(barrel, 'index.ts'),
      "import items from './items';\n\nexport default {\n  items,\n};\n"
    );

    const result = scaffold(sandbox.root, [
      'items',
      '--group',
      '_public',
      '--data',
      'client',
      '--service',
      'items',
      '--shape',
      'detail',
      '--i18n',
    ]);

    expect(result.exit).toBe(0);
    expect(read(barrel, 'index.ts')).toContain(
      "import itemsDetail from './items-detail';"
    );
    expect(read(barrel, 'items-detail.ts')).toContain(
      "displayName: 'Display name',"
    );
    expect(
      read(sandbox.root, 'app', 'pages', 'items', 'id', 'page.tsx')
    ).toContain("useTranslation('pages', {keyPrefix: 'itemsDetail'})");

    const fallback = read(
      sandbox.root,
      'app',
      'pages',
      'items',
      'id',
      'hydrate-fallback',
      'index.tsx'
    );

    expect(fallback).toContain(
      '\n        <dl aria-hidden={true} className="flex flex-col gap-1" inert={true}>\n'
    );
    expect(fallback).toContain(
      '\n          <dt className="font-semibold">\n            <span className="skeleton">{t(\'fields.displayName\')}</span>\n'
    );
  });
});

const dataArgs = (...extra: string[]): string[] => [
  'items',
  '--group',
  '_public',
  ...extra,
];

describe('scaffold route --data: refusals write nothing', () => {
  let sandbox: Sandbox;

  beforeEach(() => {
    sandbox = setupSandbox('gaia-route-data-');
  });

  afterEach(() => {
    sandbox.cleanup();
  });

  const expectNothingWritten = (): void => {
    expect(existsSync(path.join(sandbox.root, 'app', 'routes'))).toBe(false);
    expect(existsSync(path.join(sandbox.root, 'app', 'pages'))).toBe(false);
  };

  describe('scaffold route --data refuses each bad request and writes nothing', () => {
    type ServiceOptions = Parameters<typeof writeItemsService>[1];

    const loaderRows = ['client', 'query'].map((data) => ({
      args: dataArgs(
        '--data',
        data,
        '--service',
        'items',
        '--shape',
        'list',
        '--loader'
      ),
      name: `--data ${data} with --loader`,
      service: {queries: true, query: true},
      stderr: ['--loader does not combine with --data', 'HydrateFallback'],
    }));

    test.each([
      {
        args: dataArgs(
          '--data',
          'query',
          '--service',
          'items',
          '--shape',
          'list'
        ),
        name: '--data query without TanStack Query names the init command',
        service: {queries: true, query: false},
        stderr: ['init configure-data-layer --query true'],
      },
      ...loaderRows,
      {
        args: dataArgs('--data', 'server', '--shape', 'list'),
        name: '--data server without --service',
        service: undefined as ServiceOptions,
        stderr: ['--data needs --service'],
      },
      {
        args: dataArgs('--shape', 'list'),
        name: '--shape without --data',
        service: undefined as ServiceOptions,
        stderr: ['pass --data'],
      },
      {
        args: dataArgs(
          '--data',
          'static',
          '--service',
          'items',
          '--shape',
          'list'
        ),
        name: 'an unknown --data value',
        service: undefined as ServiceOptions,
        stderr: ['--data must be one of'],
      },
      {
        args: dataArgs(
          '--data',
          'server',
          '--service',
          'orders',
          '--shape',
          'list'
        ),
        name: 'a missing service folder',
        service: undefined as ServiceOptions,
        stderr: ['service folder not found'],
      },
      {
        args: dataArgs(
          '--data',
          'server',
          '--service',
          'items',
          '--shape',
          'list'
        ),
        name: 'an unreadable parsers.ts names the file and the expected shape',
        service: {
          parsers: 'export const itemSchema = buildSchema();\n',
        },
        stderr: [
          'app/services/gaia/items/parsers.ts',
          'export const itemSchema = z.object({',
        ],
      },
      {
        args: dataArgs(
          '--data',
          'server',
          '--service',
          'items',
          '--shape',
          'list'
        ),
        name: 'a field expression the scaffold cannot render is refused',
        service: {
          parsers: [
            'export const itemSchema = z.object({',
            '  id: z.string(),',
            '  tags: z.array(z.string()),',
            '});',
            '',
            'export const itemInputSchema = itemSchema.omit({id: true});',
            '',
          ].join('\n'),
        },
        stderr: ['tags: z.array(z.string()),'],
      },
      {
        args: dataArgs(
          '--data',
          'query',
          '--service',
          'items',
          '--shape',
          'detail'
        ),
        name: '--data query with a service that has no queries.ts names --queries-only',
        service: {queries: false, query: true},
        stderr: ['scaffold service items --queries-only'],
      },
    ])('$name', ({args, service, stderr}) => {
      writeItemsService(sandbox.root, service);

      const result = scaffold(sandbox.root, args);

      expect(result.exit).toBe(1);

      for (const fragment of stderr) {
        expect(result.stderr).toContain(fragment);
      }
      expectNothingWritten();
    });
  });
});
