import {expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

const ROUTE_TEST = 'apps/web/app/route-tests/x/tests/x.test.ts';
const SERVER_ROUTE_TEST = 'apps/web/test/x.server.test.ts';
const COMPONENT_TEST = 'apps/web/app/components/x/tests/x.test.tsx';
const REQUEST_SPEC = 'apps/web/.playwright/e2e/request.spec.ts';
const PAGE_SPEC = 'apps/web/.playwright/e2e/page.spec.ts';
const NO_REQUEST_SPEC = 'apps/web/.playwright/e2e/index.spec.ts';
const STORY = 'apps/web/app/pages/x/tests/index.stories.tsx';
const TITLE = 'ignores a forged owner';
const EACH_TEST = 'apps/web/test/each.server.test.ts';
const FOR_TEST = 'apps/web/test/for.server.test.ts';
const DATA_TEST = 'apps/web/test/data.server.test.ts';
const SIGNED_IN_SPEC = 'apps/web/.playwright/e2e/signed-in.spec.ts';
const FORM_POST_SPEC = 'apps/web/.playwright/e2e/form-post.spec.ts';
const NAMED_RESPONSE_SPEC = 'apps/web/.playwright/e2e/named-response.spec.ts';
const RENAMED_PAGE_SPEC = 'apps/web/.playwright/e2e/renamed-page.spec.ts';
const CLICKED_PAGE_SPEC = 'apps/web/.playwright/e2e/clicked-page.spec.ts';
const PAGE_OBJECT_SPEC = 'apps/web/.playwright/e2e/page-object.spec.ts';
const MATCHED_RESPONSE_SPEC =
  'apps/web/.playwright/e2e/matched-response.spec.ts';
const READ_PAGE_OBJECT_SPEC =
  'apps/web/.playwright/e2e/read-page-object.spec.ts';
const PARSED_SPEC = 'apps/web/.playwright/e2e/parsed.spec.ts';
const DISABLED_SPEC = 'apps/web/.playwright/e2e/disabled.spec.ts';
const ATTRIBUTE_SPEC = 'apps/web/.playwright/e2e/attribute.spec.ts';

// Assembled at run time: a fixture's skip marker spelled out reads to the fix
// verifier as a test of this file being disabled.
const SKIP = 'skip';
const TODO = 'todo';

/** Route test files that hold the title without a running test of that name. */
const HOLDER_SOURCES: [name: string, slug: string, text: string][] = [
  ['a skipped test', 'skipped', `test.${SKIP}('${TITLE}', () => {});\n`],
  [
    'a skipped suite',
    'suite',
    `describe.${SKIP}('x', () => {\n  test('${TITLE}', () => {});\n});\n`,
  ],
  [
    'a test that skips itself',
    'itself',
    `test('${TITLE}', () => {\n  test.${SKIP}();\n});\n`,
  ],
  [
    'a skipped table after a running one',
    'table',
    `test.each([1])('other', () => {});\ntest.${SKIP}.each([1])('${TITLE}', () => {});\n`,
  ],
  [
    'a test its options skip',
    'option-skip',
    `test('${TITLE}', {${SKIP}: true}, () => {});\n`,
  ],
  [
    'a test its options leave to do',
    'option-todo',
    `test('${TITLE}', {${TODO}: true}, () => {});\n`,
  ],
  [
    'a test that skips through its context',
    'context',
    `test('${TITLE}', ({${SKIP}}) => {\n  ${SKIP}();\n});\n`,
  ],
  [
    'a test that skips on its context object',
    'context-object',
    `test('${TITLE}', (context) => {\n  context.${SKIP}(true);\n});\n`,
  ],
  [
    'a suite its options skip',
    'suite-option',
    `describe('x', {${SKIP}: true}, () => {\n  test('${TITLE}', () => {});\n});\n`,
  ],
  ['a test left to do', 'to-do', `test.${TODO}('${TITLE}');\n`],
  [
    'a conditionally skipped test',
    'conditional',
    `test.${SKIP}If(true)('${TITLE}', () => {});\n`,
  ],
  ['a line comment', 'line', `// test('${TITLE}', () => {});\n`],
  ['a block comment', 'block', `/*\ntest('${TITLE}', () => {});\n*/\n`],
  [
    'a suite name',
    'describe',
    `describe('${TITLE}', () => {\n  test('x', () => {});\n});\n`,
  ],
];
const HOLDERS = HOLDER_SOURCES.map(([name, slug, text]) => ({
  file: `apps/web/test/${slug}.server.test.ts`,
  name,
  text,
}));

/** The snapshot flag of each check of the writer's edits, in order. */
const checksOf = (world: ReturnType<typeof newWorld>): string[] =>
  world.runs.flatMap((argv) =>
    argv.filter((argument) => argument.startsWith('--writer-'))
  );

/** The dispatch the writer gets for one behavior the fixer declared, and how its edit is checked. */
const dispatchFor = async (
  kind: string,
  sibling?: string | {file: string; title: string}
): Promise<{checks: string[]; events: string; prompt: string}> => {
  const world = newWorld();
  const effects = worldEffects(world);

  for (const file of [
    ROUTE_TEST,
    SERVER_ROUTE_TEST,
    COMPONENT_TEST,
    NO_REQUEST_SPEC,
    STORY,
  ]) {
    effects.files.set(`/tree/${file}`, `test('${TITLE}', () => {});\n`);
  }

  const request = `test('${TITLE}', async ({request}) => {\n  await request.post('/x');\n});\n`;

  effects.files.set(`/tree/${REQUEST_SPEC}`, request);
  effects.files.set(
    `/tree/${PAGE_SPEC}`,
    `${request}test('shows it', async ({page}) => {\n  await page.goto('/x');\n});\n`
  );

  effects.files.set(
    `/tree/${EACH_TEST}`,
    `it.each([\n  ['a'],\n])('${TITLE}', () => {});\n`
  );
  effects.files.set(
    `/tree/${FOR_TEST}`,
    `test.for([['a'], ['b']])('${TITLE}', ([value]) => {});\n`
  );
  effects.files.set(
    `/tree/${DATA_TEST}`,
    `test('${TITLE}', async () => {\n  const ${TODO} = await createItem(${TODO}, {${SKIP}: 0});\n  expect(result.${TODO}.ownerId).toStrictEqual({${TODO}});\n});\n`
  );
  effects.files.set(
    `/tree/${SIGNED_IN_SPEC}`,
    `test('${TITLE}', async ({signedInRequest}) => {\n  await signedInRequest.post('/x');\n});\n`
  );

  for (const [file, response] of [
    [FORM_POST_SPEC, 'page'],
    [NAMED_RESPONSE_SPEC, 'signUpPage'],
  ]) {
    effects.files.set(
      `/tree/${file}`,
      `test('${TITLE}', async ({request}) => {\n  const ${response} = await request.get('/x');\n  const html = await ${response}.text();\n  await request.post('/x', {form: {html}});\n});\n`
    );
  }

  // A fixture may hold a browser page under any name.
  for (const [file, step] of [
    [RENAMED_PAGE_SPEC, "goto('/x')"],
    [CLICKED_PAGE_SPEC, "click('#save')"],
    [DISABLED_SPEC, 'save.isDisabled()'],
    [ATTRIBUTE_SPEC, "save.getAttribute('href')"],
  ]) {
    effects.files.set(
      `/tree/${file}`,
      `test('${TITLE}', async ({request, admin}) => {\n  await request.post('/x');\n  await admin.${step};\n});\n`
    );
  }

  effects.files.set(
    `/tree/${PAGE_OBJECT_SPEC}`,
    `test('${TITLE}', async ({request, settings}) => {\n  await request.post('/x');\n  await settings.open();\n  await expect(settings.heading).toBeVisible();\n});\n`
  );
  effects.files.set(
    `/tree/${READ_PAGE_OBJECT_SPEC}`,
    `test('${TITLE}', async ({request, settings}) => {\n  await request.post('/x');\n  await settings.open();\n  expect(await settings.heading.textContent()).toBe('Ada');\n});\n`
  );
  effects.files.set(
    `/tree/${MATCHED_RESPONSE_SPEC}`,
    `test('${TITLE}', async ({request}) => {\n  const signUpPage = await request.get('/x');\n  await expect(signUpPage).toBeOK();\n  await expect(signUpPage).not.toBeOK();\n  await request.post('/x');\n});\n`
  );

  effects.files.set(
    `/tree/${PARSED_SPEC}`,
    `test('${TITLE}', async ({request}) => {\n  const signUpPage = await request.get('/x');\n  await expect(signUpPage, 'the form loads').toBeOK();\n  parseHtml(await signUpPage.text()).querySelector('input')?.getAttribute('value');\n  await request.post('/x');\n});\n`
  );

  for (const {file, text} of HOLDERS) {
    effects.files.set(`/tree/${file}`, text);
  }

  effects.files.set('/elsewhere/x.test.ts', `test('${TITLE}', () => {});\n`);

  const {call, specs} = scriptedCalls([
    fixer(world, effects, {
      behaviors: [
        {
          behavior: 'the owner is never read',
          kind,
          // The fixer's JSON is unchecked, so a row may send the wrong shape.
          sibling_test: sibling as undefined | {file: string; title: string},
        },
      ],
    }),
    writer(world, effects, {reason: 'not needed here', status: 'cannot_write'}),
  ]);

  const flow = flowContext(effects, call);

  await runFix(flow, 'round-1', [finding()]);

  return {
    checks: checksOf(world),
    events: effects.files.get(`${flow.auditFolder}/events.jsonl`) ?? '',
    prompt: specs[1]?.prompt ?? '',
  };
};

test.each([
  ['a route test', ROUTE_TEST, ROUTE_TEST],
  ['an absolute path', `/tree/${ROUTE_TEST}`, ROUTE_TEST],
  ['a route test outside route-tests', SERVER_ROUTE_TEST, SERVER_ROUTE_TEST],
  ['a spec that only sends requests', REQUEST_SPEC, REQUEST_SPEC],
  ['a table-driven test', EACH_TEST, EACH_TEST],
  ['a test table written with for', FOR_TEST, FOR_TEST],
  ['a file using todo and skip as data', DATA_TEST, DATA_TEST],
  ['a spec that sends signed-in requests', SIGNED_IN_SPEC, SIGNED_IN_SPEC],
  ['a spec that names a response page', FORM_POST_SPEC, FORM_POST_SPEC],
  [
    'a spec that names a response signUpPage',
    NAMED_RESPONSE_SPEC,
    NAMED_RESPONSE_SPEC,
  ],
  [
    'a spec that passes a response signUpPage to a matcher',
    MATCHED_RESPONSE_SPEC,
    MATCHED_RESPONSE_SPEC,
  ],
  ['a spec that reads a parsed response', PARSED_SPEC, PARSED_SPEC],
])(
  'a forgery behavior carries the sibling test the fixer named: %s',
  async (_name, file, carried) => {
    const {checks, events, prompt} = await dispatchFor('forgery', {
      file,
      title: TITLE,
    });
    const lines = prompt.split('\n');

    expect(lines).toContain('Rule (forgery): the owner is never read');
    expect(lines).toContain(`Sibling: ${carried} › ${TITLE}`);
    expect(checks).toStrictEqual(['--writer-sibling-snapshot']);
    expect(events).not.toContain('writer-no-sibling');
  }
);

test.each([
  ['no sibling test', 'none named', undefined],
  ['a component test', 'rejected', {file: COMPONENT_TEST, title: TITLE}],
  ['a spec that opens a page', 'rejected', {file: PAGE_SPEC, title: TITLE}],
  [
    'a spec that opens a page under another name',
    'rejected',
    {file: RENAMED_PAGE_SPEC, title: TITLE},
  ],
  [
    'a spec that clicks in a page under another name',
    'rejected',
    {file: CLICKED_PAGE_SPEC, title: TITLE},
  ],
  [
    'a spec that asserts on a page object',
    'rejected',
    {file: PAGE_OBJECT_SPEC, title: TITLE},
  ],
  [
    'a spec that reads a page object',
    'rejected',
    {file: READ_PAGE_OBJECT_SPEC, title: TITLE},
  ],
  [
    'a spec that asks a page object if it is disabled',
    'rejected',
    {file: DISABLED_SPEC, title: TITLE},
  ],
  [
    'a spec that awaits an attribute of a page object',
    'rejected',
    {file: ATTRIBUTE_SPEC, title: TITLE},
  ],
  [
    'a spec that sends no request',
    'rejected',
    {file: NO_REQUEST_SPEC, title: TITLE},
  ],
  ['a story', 'rejected', {file: STORY, title: TITLE}],
  [
    'a missing file',
    'rejected',
    {file: 'apps/web/app/route-tests/gone.test.ts', title: TITLE},
  ],
  ['a title the file lacks', 'rejected', {file: ROUTE_TEST, title: 'other'}],
  ['no title', 'rejected', {file: ROUTE_TEST, title: ''}],
  ['a part of a title', 'rejected', {file: ROUTE_TEST, title: 'forged'}],
  ['a sibling sent as a string', 'rejected', `${ROUTE_TEST} › ${TITLE}`],
  ...HOLDERS.map(
    ({file, name}): [string, string, {file: string; title: string}] => [
      name,
      'rejected',
      {file, title: TITLE},
    ]
  ),
  [
    'a file outside the checkout',
    'rejected',
    {file: '../elsewhere/x.test.ts', title: TITLE},
  ],
])(
  '%s adds no sibling line, and the log says why',
  async (_name, why, sibling) => {
    const {checks, events, prompt} = await dispatchFor('forgery', sibling);

    expect(prompt).toContain('Rule (forgery): the owner is never read');
    expect(prompt).not.toContain('Sibling:');
    expect(checks).toStrictEqual(['--writer-snapshot']);
    expect(events).toContain('"kind":"writer-no-sibling"');
    expect(events).toContain(`"reason":"${why}"`);
  }
);

test.each(['access', 'secret'])(
  'a rule of kind %s takes no sibling test',
  async (kind) => {
    const {checks, events, prompt} = await dispatchFor(kind, {
      file: ROUTE_TEST,
      title: TITLE,
    });

    expect(prompt).toContain(`Rule (${kind}): the owner is never read`);
    expect(prompt).not.toContain('Sibling:');
    expect(checks).toStrictEqual(['--writer-snapshot']);
    expect(events).not.toContain('writer-no-sibling');
  }
);

const siblingBehavior = {
  behavior: 'the owner is never read',
  kind: 'forgery',
  sibling_test: {file: ROUTE_TEST, title: TITLE},
};

test("a gate repair of the story keeps the sibling's license", async () => {
  const world = newWorld({
    gate: {lint: [1]},
    gateOutput: {lint: `${STORY}: missing await`},
  });
  const effects = worldEffects(world);

  effects.files.set('/tree/apps/web/package.json', '{}');
  effects.files.set(`/tree/${ROUTE_TEST}`, `test('${TITLE}', () => {});\n`);

  const {call} = scriptedCalls([
    fixer(world, effects, {behaviors: [siblingBehavior]}),
    writer(world, effects, {file: STORY, status: 'written'}),
    idle,
  ]);

  await runFix(flowContext(effects, call), 'round-1', [finding()]);

  expect(checksOf(world)).toStrictEqual([
    '--writer-sibling-snapshot',
    '--writer-sibling-snapshot',
  ]);
});

test('an edit the writer reports no written test for is put back', async () => {
  const world = newWorld({writerDelta: [STORY]});
  const effects = worldEffects(world);
  const {call} = scriptedCalls([
    fixer(world, effects, {behaviors: [siblingBehavior]}),
    writer(world, effects, {reason: 'a type error', status: 'cannot_write'}),
  ]);

  await runFix(flowContext(effects, call), 'round-1', [finding()]);

  expect(effects.runs).toContainEqual(
    expect.objectContaining({
      args: [`/tree/${STORY}`, expect.stringContaining('/set-aside/')],
      command: 'mv',
    })
  );
});
