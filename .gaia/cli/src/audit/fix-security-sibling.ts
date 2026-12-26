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
// The fixtures that cannot hold a browser page, with the seeding ones that
// `.playwright/fixtures.ts` describes, unless they are named after a page, and
// `playwright`, under its own name only, since `OTHER_PLAYWRIGHT_USE` looks for
// that name. A page object may have any name and any method, so every other
// fixture counts as one: a spec wrongly read as holding a page only leaves the
// story's test unedited.
const PAGE_FREE_FIXTURE =
  /^(?!given\w*Page)(?:baseURL|browserName|given[A-Z]\w*|playwright|\w+Request|request|workerServer)$/u;
// Any use of `playwright` but to make requests, a helper it is handed to
// included, since any other may reach a browser.
const OTHER_PLAYWRIGHT_USE = /(?<![@\w$])playwright\b(?! ?\.request ?\.)/u;
// The names a function takes out of its first parameter, up to the first brace
// after them. Playwright allows a test or hook to take its fixtures in no other
// way. Any function counts, since a file may give `test` another name, except a
// callback that is the first argument of a method other than a hook, `fail` or
// `slow`, as in `cases.map(({role}) => ...)`. For text with single spaces.
const DESTRUCTURED_PARAMETER =
  /(?<!\.(?!(?:(?:after|before)(?:All|Each)|fail|slow)\b)\w+\( ?)(?:\basync ?|\bfunction ?\*? ?[\w$]* ?|(?<![\w$)>\]] ?))\( ?\{([^{}]*)(\}?)/gu;
// A whole parameter list that is empty or starts by taking fixtures, up to the
// body it belongs to.
const PARAMETERS = String.raw`\( ?(?:\{[^()]*)?\)(?: ?: ?[\w$][\w$.<> ]*)? ?(?:=>|\{)`;
const PARAMETER_LISTS = new RegExp(PARAMETERS, 'gu');
// A test or hook whose function is not seen written in place, so its fixtures
// are not in sight: any call but one with at most a plain title and a details
// object before the function, a hook's title a string. The calls named here take
// no such function.
const CALLBACK_ELSEWHERE = new RegExp(
  String.raw`(?:(?<![.\w$])(?:test|it)(?!\.(?:describe\.configure|info|setTimeout|use)\(|\.slow\( ?\))(?:\.\w+)*|\.(?:after|before)(?:All|Each))\((?! ?(?:(?:(['"\x60])(?:\\.|(?!\1)[^\\])*\1|[\w$.]+) ?, ?)?(?:\{(?:[^{}]|\{[^{}]*\})*\} ?, ?)?(?:async ?)?(?:function ?\*? ?[\w$]* ?)?${PARAMETERS})|\.(?:after|before)(?:All|Each)\( ?[\w$.]+ ?,`,
  'u'
);
// A browser the spec starts or connects to itself needs no fixture.
const STARTS_BROWSER = /\.(?:connect\w*|launch\w*|newPage)\(/u;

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

/** Whether a browser page may be open in the spec. */
const mayHoldPage = (spec: string): boolean => {
  const text = spec.replaceAll(/\s+/gu, ' ');

  return (
    CALLBACK_ELSEWHERE.test(text) ||
    STARTS_BROWSER.test(text) ||
    OTHER_PLAYWRIGHT_USE.test(text.replaceAll(PARAMETER_LISTS, '')) ||
    [...text.matchAll(DESTRUCTURED_PARAMETER)].some(
      ([, names = '', end]) =>
        end === '' ||
        names
          .split(',')
          .map((name) => name.trim())
          .some(
            (name) =>
              name !== '' &&
              (!PAGE_FREE_FIXTURE.test(name.split(':', 1)[0]?.trim() ?? '') ||
                /^playwright ?:/u.test(name))
          )
    )
  );
};

const isRequestTest = (file: string, text: string): boolean => {
  if (!file.startsWith(WEB_APP_PREFIX)) return false;

  const inPackage = file.slice(WEB_APP_PREFIX.length);

  return (
    ROUTE_TEST.test(inPackage) ||
    (PLAYWRIGHT_SPEC.test(inPackage) &&
      SENDS_REQUEST.test(text) &&
      !mayHoldPage(text))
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
