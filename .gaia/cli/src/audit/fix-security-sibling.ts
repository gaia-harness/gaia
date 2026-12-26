/**
 * Decides whether a story's forgery test may be edited: only when a route or
 * real-server test of the same rule exists.
 */
import path from 'node:path';
import type {FixSession, SecurityBehavior} from './fix-session.js';
import {spelled} from './fix-siblings.js';
import {WEB_APP_PREFIX} from './route.js';
import {logEvent} from './state.js';

// The layers of `.claude/doctrine/testing-react.md`, **Path to layer**.
const ROUTE_TEST =
  /^(?:app\/route-tests\/.*\.test\.ts|test\/.*\.server\.test\.ts)$/u;
const PLAYWRIGHT_SPEC = /^\.playwright\/.*\.spec\.ts$/u;
// `request`, or a context named after it such as `signedInRequest`.
const SENDS_REQUEST = /\b(?:\w+R|r)equest\.\w+\(/u;
// The fixtures that cannot hold a browser page. A page object may have any name
// and any method, so every other fixture counts as one: a spec wrongly read as
// holding a page only leaves the story's test unedited.
const PAGE_FREE_FIXTURE = /^(?:baseURL|browserName|\w+Request|request)$/u;
// The names a function takes out of its first parameter, up to the first brace
// after them. Playwright allows a test or hook to take its fixtures in no other
// way. Helpers written this way are read too. For text with single spaces.
const DESTRUCTURED_PARAMETER =
  /(?:\basync ?|\bfunction ?\*? ?[\w$]* ?|(?<!=> ?)(?<![\w$)\]] ?))\( ?\{([^{}]*)(\}?)/gu;
// A test or hook given a function by name, whose fixtures are not in sight.
const NAMED_CALLBACK =
  /\b(?:test|it)(?:\.\w+)*\(\s*(?:(['"\u0060])(?:\\.|(?!\1)[\s\S])*?\1|[\w$.]+)\s*,\s*[\w$.]+\s*\)|\.(?:before|after)(?:All|Each)\(\s*[\w$.]+\s*\)/u;
// A browser the spec starts itself needs no fixture.
const STARTS_BROWSER = /\b(?:chromium|firefox|webkit)\s*\.\s*\w+\(/u;

// The table of an `.each` or `.for` may span lines, but never into the next
// declaration.
const TABLE = String.raw`\.(?:each|for)\b(?:(?!^[ \t]*(?:test|it|describe)\b)[\s\S])*?[)\x60]`;

// A test can be stopped by a modifier, its options, its context or its suite,
// and telling which test a marker reaches needs a parser, so any marker rejects
// the whole file. Only marker forms count: `todo` and `skip` are also ordinary
// names for data and pagination.
const SKIPS = [
  // A modifier.
  /\b(?:test|it|describe|suite)(?:\s*\.\s*\w+)*\s*\.\s*(?:fixme|runIf|skip|skipIf|todo)\b/u,
  // An option of a test or suite.
  new RegExp(
    String.raw`^[ \t]*(?:test|it|describe|suite)(?:\.\w+)*(?:${TABLE})?\(\s*(?:(['"\x60])(?:\\.|(?!\1)[\s\S])*?\1|[\w$.]+)\s*,\s*\{(?:[^{}]|\{[^{}]*\})*?\b(?:skip|todo)\s*[:,}]`,
    'mu'
  ),
  // A `skip` taken from the test context, or called on it.
  /,\s*(?:async\s*)?\(\s*\{[^{}]*\bskip\b/u,
  /(?<![$.\w])skip\s*\(|\.skip\(\s*\)|\b(?:context|ctx|t|testInfo)\.skip\(/u,
];
const BLOCK_COMMENT = /^[ \t]*\/\*[\s\S]*?\*\//gmu;

/** Whether a test that runs is declared with exactly this title. */
const declaresTest = (text: string, title: string): boolean => {
  const code = text.replaceAll(BLOCK_COMMENT, '');
  const declaration = String.raw`^[ \t]*(?:test|it)(?:\.(?:only|concurrent|sequential))*`;
  const escaped = title.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

  return (
    !SKIPS.some((marker) => marker.test(code)) &&
    new RegExp(
      String.raw`${declaration}(?:${TABLE})?\(\s*(['"\x60])${escaped}\1\s*,`,
      'mu'
    ).test(code)
  );
};

/** Whether a function in the spec takes a fixture that may hold a browser page. */
const takesPage = (text: string): boolean =>
  [...text.replaceAll(/\s+/gu, ' ').matchAll(DESTRUCTURED_PARAMETER)].some(
    ([, names = '', end]) =>
      end === '' ||
      names
        .split(',')
        .map((name) => name.split(':', 1)[0]?.trim() ?? '')
        .some((name) => name !== '' && !PAGE_FREE_FIXTURE.test(name))
  );

const isRequestTest = (file: string, text: string): boolean => {
  if (!file.startsWith(WEB_APP_PREFIX)) return false;

  const inPackage = file.slice(WEB_APP_PREFIX.length);

  return (
    ROUTE_TEST.test(inPackage) ||
    (PLAYWRIGHT_SPEC.test(inPackage) &&
      SENDS_REQUEST.test(text) &&
      !takesPage(text) &&
      !NAMED_CALLBACK.test(text) &&
      !STARTS_BROWSER.test(text))
  );
};

/**
 * The line that lets the writer edit a story's forgery test. Without it the
 * writer reports `cannot_write` rather than dropping an assertion nothing else
 * covers, and the local event log says why it is missing.
 */
export const siblingLine = (
  {context}: FixSession,
  {behavior, kind, sibling}: SecurityBehavior
): string => {
  if (kind !== 'forgery') return '';

  if (sibling?.title) {
    const file = spelled(context, sibling.file);
    const text = context.effects.readFile(path.join(context.root, file)) ?? '';

    if (declaresTest(text, sibling.title) && isRequestTest(file, text)) {
      return `\nSibling: ${file} › ${sibling.title}`;
    }
  }

  logEvent(context, {
    behavior,
    kind: 'writer-no-sibling',
    reason: sibling === undefined ? 'none named' : 'rejected',
    sibling,
  });

  return '';
};
