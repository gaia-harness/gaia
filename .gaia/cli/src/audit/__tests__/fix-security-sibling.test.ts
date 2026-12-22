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

/** The snapshot flag of each check of the writer's edits, in order. */
const checksOf = (world: ReturnType<typeof newWorld>): string[] =>
  world.runs.flatMap((argv) =>
    argv.filter((argument) => argument.startsWith('--writer-'))
  );

/** The dispatch the writer gets for one behavior the fixer declared, and how its edit is checked. */
const dispatchFor = async (
  kind: string,
  sibling?: {file: string; title: string}
): Promise<{checks: string[]; events: string; prompt: string}> => {
  const world = newWorld();
  const effects = worldEffects(world);

  for (const file of [ROUTE_TEST, SERVER_ROUTE_TEST, COMPONENT_TEST, STORY]) {
    effects.files.set(`/tree/${file}`, `test('${TITLE}', () => {});\n`);
  }

  const request = `test('${TITLE}', async ({request}) => {\n  await request.post('/x');\n});\n`;

  effects.files.set(`/tree/${REQUEST_SPEC}`, request);
  effects.files.set(
    `/tree/${PAGE_SPEC}`,
    `${request}test('shows it', async ({page}) => {\n  await page.goto('/x');\n});\n`
  );
  effects.files.set(
    `/tree/${NO_REQUEST_SPEC}`,
    `test('${TITLE}', () => {});\n`
  );

  effects.files.set('/elsewhere/x.test.ts', `test('${TITLE}', () => {});\n`);

  const {call, specs} = scriptedCalls([
    fixer(world, effects, {
      behaviors: [
        {behavior: 'the owner is never read', kind, sibling_test: sibling},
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
  ['a server test outside a route', SERVER_ROUTE_TEST, SERVER_ROUTE_TEST],
  ['a spec that only sends requests', REQUEST_SPEC, REQUEST_SPEC],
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
      args: ['-f', '--', `/tree/${STORY}`],
      command: 'rm',
    })
  );
});
