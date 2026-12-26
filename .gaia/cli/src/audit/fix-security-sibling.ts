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
// Wide on purpose: a spec wrongly read as opening a page only leaves the
// story's test unedited. A fixture may hold a page under any name, so common
// methods and matchers of a page or its parts count too; a spec that uses only
// others is missed.
const OPENS_PAGE =
  /page\s*[(),.:}]|\.\s*(?:blur|check|click|dblclick|dispatchEvent|dragTo|evaluate|fill|focus|frameLocator|getBy\w+|go(?:Back|Forward|to)|hover|all(?:InnerTexts|TextContents)|inner(?:HTML|Text)|inputValue|is(?:Checked|Disabled|Editable|Enabled|Hidden|Visible)|locator|press(?:Sequentially)?|reload|screenshot|scrollIntoViewIfNeeded|selectOption|selectText|set(?:Checked|Content|InputFiles|ViewportSize)|tap|textContent|title|to(?:Be(?:Attached|Checked|Disabled|Editable|Empty|Enabled|Focused|Hidden|InViewport|Visible)|Contain(?:Class|Text)|Have(?:Accessible\w+|Attribute|Class|Count|CSS|Id|JSProperty|Role|Screenshot|Text|Title|URL|Values?)|MatchAriaSnapshot)|type|uncheck|waitFor(?:Event|Function|LoadState|Request|Response|Selector|URL)?)\s*\(/iu;
// A node the spec parsed out of a response has `getAttribute` too, but only a
// browser page or one of its parts returns a promise from it.
const AWAITED_ATTRIBUTE =
  /\bawait\s+[\w$]+(?:\s*\??\.\s*[\w$]+(?:\((?:[^()]|\([^()]*\))*\))?|\[[^\]]*\])*\s*\??\.\s*getAttribute\s*\(/u;
// A response held in a variable whose name ends in `page`, as a spec that gets
// a form page over HTTP may write it. A browser page has none of these methods,
// and `toBeOK` accepts only a response.
const RESPONSE_READ =
  /\b\w*page\.(?:body|headers|headersArray|json|ok|status|statusText|text)\(\)|\bexpect(?:\.soft)?\(\s*\w*page\s*(?:,[^()]*)?\)(?:\s*\.\s*not)?\s*\.\s*toBeOK\(\)/giu;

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

const isRequestTest = (file: string, text: string): boolean => {
  if (!file.startsWith(WEB_APP_PREFIX)) return false;

  const inPackage = file.slice(WEB_APP_PREFIX.length);

  return (
    ROUTE_TEST.test(inPackage) ||
    (PLAYWRIGHT_SPEC.test(inPackage) &&
      SENDS_REQUEST.test(text) &&
      !OPENS_PAGE.test(text.replaceAll(RESPONSE_READ, '')) &&
      !AWAITED_ATTRIBUTE.test(text))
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
