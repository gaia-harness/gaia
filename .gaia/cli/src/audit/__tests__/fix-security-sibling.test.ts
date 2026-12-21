import {expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

const ROUTE_TEST = 'apps/web/app/routes/tests/x.test.ts';
const STORY = 'apps/web/app/pages/x/tests/index.stories.tsx';
const TITLE = 'ignores a forged owner';
const LINE = `Sibling: ${ROUTE_TEST} › ${TITLE}`;

/** The dispatch the writer gets for one behavior the fixer declared. */
const dispatchFor = async (
  kind: string,
  sibling?: {file: string; title: string}
): Promise<string> => {
  const world = newWorld();
  const effects = worldEffects(world);

  for (const file of [ROUTE_TEST, STORY]) {
    effects.files.set(`/tree/${file}`, `test('${TITLE}', () => {});\n`);
  }

  effects.files.set('/elsewhere/x.test.ts', `test('${TITLE}', () => {});\n`);

  const {call, specs} = scriptedCalls([
    fixer(world, effects, {
      behaviors: [
        {behavior: 'the owner is never read', kind, sibling_test: sibling},
      ],
    }),
    writer(world, effects, {reason: 'not needed here', status: 'cannot_write'}),
  ]);

  await runFix(flowContext(effects, call), 'round-1', [finding()]);

  return specs[1]?.prompt ?? '';
};

test.each([
  ['by its path from the root', ROUTE_TEST],
  ['by its absolute path', `/tree/${ROUTE_TEST}`],
])(
  'a forgery behavior carries the sibling test the fixer named %s',
  async (_name, file) => {
    const prompt = await dispatchFor('forgery', {file, title: TITLE});
    const lines = prompt.split('\n');

    expect(lines).toContain('Rule (forgery): the owner is never read');
    expect(lines).toContain(LINE);
  }
);

test.each([
  ['no sibling test', 'forgery', undefined],
  ['an access behavior', 'access', {file: ROUTE_TEST, title: TITLE}],
  ['a secret behavior', 'secret', {file: ROUTE_TEST, title: TITLE}],
  ['a story', 'forgery', {file: STORY, title: TITLE}],
  ['a missing file', 'forgery', {file: 'gone.test.ts', title: TITLE}],
  ['a title the file lacks', 'forgery', {file: ROUTE_TEST, title: 'other'}],
  ['no title', 'forgery', {file: ROUTE_TEST, title: ''}],
  [
    'a file outside the checkout',
    'forgery',
    {file: '../elsewhere/x.test.ts', title: TITLE},
  ],
])('%s adds no sibling line', async (_name, kind, sibling) => {
  const prompt = await dispatchFor(kind, sibling);

  expect(prompt).toContain(`Rule (${kind}): the owner is never read`);
  expect(prompt).not.toContain('Sibling:');
});
