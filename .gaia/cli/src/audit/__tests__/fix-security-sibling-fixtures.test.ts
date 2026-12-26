import {expect, test} from 'vitest';
import {siblingLine} from '../fix-security-sibling.js';
import type {FixSession} from '../fix-session.js';
import {
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const TITLE = 'ignores a forged owner';
const SPEC = 'apps/web/.playwright/e2e/x.spec.ts';
const LICENSE = `\nSibling: ${SPEC} › ${TITLE}`;
const SEND = "await request.post('/x');";
const FORGERY_TEST = `test('${TITLE}', async ({request}) => {\n  ${SEND}\n});\n`;

/** A spec whose forgery test takes `fixtures` and ends with `step`. */
const forgerySpec = (fixtures: string, step: string): string =>
  `test('${TITLE}', async ({${fixtures}}) => {\n  ${SEND}\n  ${step}\n});\n`;

/** The line a story's writer gets when `text` is the spec named as its sibling. */
const lineFor = (text: string): string => {
  const effects = worldEffects(newWorld());

  effects.files.set(`/tree/${SPEC}`, text);

  const session = {
    context: flowContext(effects, scriptedCalls([]).call),
  } as FixSession;

  return siblingLine(session, {
    behavior: 'the owner is never read',
    kind: 'forgery',
    sibling: {file: SPEC, title: TITLE},
  });
};

test.each([
  ['only the request fixture', FORGERY_TEST],
  [
    'every page-free fixture, renamed, typed and beside the test info',
    `test('${TITLE}', async ({\n  baseURL,\n  browserName,\n  request: api,\n  adminRequest,\n}: Fixtures, testInfo) => {\n  await adminRequest.post('/x');\n});\n`,
  ],
  [
    'a response held in a variable named after a page',
    forgerySpec(
      'request',
      "const landingPage = await request.get('/x');\n  parse(landingPage).getAttribute('value');"
    ),
  ],
  [
    'objects passed to calls and hooks without fixtures',
    `test.use({locale: 'en'});\ntest.beforeAll('starts', async () => {});\n${forgerySpec(
      'request',
      "send(JSON.stringify({owner: 'forged'}), () => ({owner: 'x'}));"
    )}`,
  ],
  [
    'a second request context, and a title with an escaped quote',
    `test('refuses the owner\\'s, or another\\'s, form', async () => {});\n${forgerySpec(
      'request, playwright',
      'const other = await playwright.request.newContext();'
    )}`,
  ],
  [
    'a seeded record',
    forgerySpec(
      'request, givenThing, workerServer',
      "await givenThing({name: 'x'});"
    ),
  ],
  [
    'callbacks that take apart what is not a fixture',
    `cases.forEach(({role}) => {\n${forgerySpec(
      'request',
      "response.headersArray().find(({name}) => name === 'set-cookie');\n  await seed<Owner>({kind: 1});"
    )}});\n`,
  ],
])('a spec is a request test with %s', (_name, text) => {
  expect(lineFor(text)).toBe(LICENSE);
});

test.each([
  [
    'counts through a page object',
    forgerySpec(
      'request, settings',
      'expect(await settings.rows.count()).toBe(1);'
    ),
  ],
  [
    'awaits an attribute after a non-null assertion',
    forgerySpec(
      'request, settings',
      "await settings.link!.getAttribute('href');"
    ),
  ],
  [
    'awaits several attributes at once',
    forgerySpec(
      'request, settings',
      "await Promise.all([settings.link.getAttribute('href')]);"
    ),
  ],
  [
    'takes a page object in another test',
    `${FORGERY_TEST}test('x', async function ({settings}) {\n  await settings.open();\n});\n`,
  ],
  [
    'takes a page object in a hook',
    `test.beforeEach(async ({settings}) => settings.open());\n${FORGERY_TEST}`,
  ],
  [
    'takes a fixture apart',
    forgerySpec('request, settings: {rows}', 'await rows.count();'),
  ],
  [
    'takes the rest of the fixtures',
    forgerySpec('request, ...others', 'await others.settings.open();'),
  ],
  ['names a test callback', `test('x', openSettings);\n${FORGERY_TEST}`],
  ['names a hook callback', `test.beforeEach(openSettings);\n${FORGERY_TEST}`],
  [
    'names a test callback after its details',
    `test('x', {tag: '@smoke'}, openSettings);\n${FORGERY_TEST}`,
  ],
  [
    'builds a test callback with a call',
    `test('x', openAs('admin'));\n${FORGERY_TEST}`,
  ],
  [
    'starts a browser itself',
    forgerySpec(
      'request, browserName',
      'const browser = await playwright[browserName].launch();'
    ),
  ],
])('a spec is not a request test when it %s', (_name, text) => {
  expect(lineFor(text)).toBe('');
});
