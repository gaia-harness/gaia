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
    `test.use({locale: 'en'});\ntest.describe.configure({mode: 'serial'});\ntest.slow();\ntest.beforeAll('starts', async () => {});\n${forgerySpec(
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
    'callbacks written in place after nested details, as a function or typed',
    `test('x', {annotation: {type: 'issue'}}, async () => {});\ntest(title, async function () {});\ntest('y', async ({request}: Fixtures): Promise<void> => {});\n${FORGERY_TEST}`,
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
    'names a test callback after nested details',
    `test('x', {annotation: {type: 'issue'}}, openSettings);\n${FORGERY_TEST}`,
  ],
  [
    'names a test callback after a computed title',
    `test('a ' + role, openSettings);\n${FORGERY_TEST}`,
  ],
  [
    'names a test callback after a title built with a call',
    `test(title(role), openSettings);\n${FORGERY_TEST}`,
  ],
  [
    'names a test callback after a comment',
    `test(/* later */ 'x', openSettings);\n${FORGERY_TEST}`,
  ],
  [
    'names a test callback in parentheses',
    `test('x', (openSettings));\n${FORGERY_TEST}`,
  ],
  [
    'names a hook callback after a computed title',
    `test.beforeAll('a ' + role, openSettings);\n${FORGERY_TEST}`,
  ],
  [
    'takes a seeding fixture named after a page',
    forgerySpec(
      'request, givenSignedInPage',
      'await givenSignedInPage.rows.count();'
    ),
  ],
  [
    'uses the playwright fixture for more than requests',
    forgerySpec(
      'request, playwright',
      'const browser = await playwright.chromium.connectOverCDP(url);'
    ),
  ],
  [
    'hands the playwright fixture to a helper',
    forgerySpec(
      'request, playwright',
      'await playwright.request.newContext();\n  await openAdmin({playwright});'
    ),
  ],
  [
    'hands the playwright fixture to an optional helper',
    forgerySpec('request, playwright', 'await openAdmin?.({playwright});'),
  ],
  [
    'hands the playwright fixture to a helper in a conditional',
    forgerySpec(
      'request, playwright',
      'const view = isCI ? await openAdmin({playwright}) : {rows: none};'
    ),
  ],
  [
    'takes a page to mark tests slow',
    `test.slow(({page}) => isSlow(page), 'reason');\n${FORGERY_TEST}`,
  ],
  [
    'takes a page behind a comment',
    `test('x', async (/* later */ {page}) => page.goto('/'));\n${FORGERY_TEST}`,
  ],
  [
    'names a callback that marks tests slow',
    `test.slow(needsSettings, 'reason');\n${FORGERY_TEST}`,
  ],
  [
    'gives a hook a title held in a variable',
    `test.beforeAll(title, async () => {});\n${FORGERY_TEST}`,
  ],
  [
    'takes a seeding fixture named after a page request',
    forgerySpec('request, givenSignedInPageRequest', ''),
  ],
  [
    'renames the playwright fixture',
    forgerySpec('request, playwright: api', 'await openAdmin(api);'),
  ],
  [
    'connects to a browser itself',
    forgerySpec(
      'request',
      'const browser = await chromium.connectOverCDP(url);'
    ),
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
