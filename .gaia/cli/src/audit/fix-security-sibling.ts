/**
 * Decides whether a story's forgery test may be edited: only when a route or
 * real-server test of the same rule exists.
 */
import path from 'node:path';
import type {FixSession, SecurityBehavior} from './fix-session.js';
import {spelled} from './fix-siblings.js';
import {WEB_APP_PREFIX} from './route.js';
import {logEvent} from './state.js';

// The layers of `.claude/doctrine/testing.md`, **Path to layer**.
const ROUTE_TEST =
  /^(?:app\/route-tests\/.*\.test\.ts|test\/.*\.server\.test\.ts)$/u;
const PLAYWRIGHT_SPEC = /^\.playwright\/.*\.spec\.ts$/u;
const SENDS_REQUEST = /\brequest\.\w+\(/u;
// Wide on purpose: a spec wrongly read as opening a page only leaves the
// story's test unedited.
const OPENS_PAGE = /page\s*[(),.:}]/iu;

const isRequestTest = (file: string, text: string): boolean => {
  if (!file.startsWith(WEB_APP_PREFIX)) return false;

  const inPackage = file.slice(WEB_APP_PREFIX.length);

  return (
    ROUTE_TEST.test(inPackage) ||
    (PLAYWRIGHT_SPEC.test(inPackage) &&
      SENDS_REQUEST.test(text) &&
      !OPENS_PAGE.test(text))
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

  if (sibling !== undefined && sibling.title !== '') {
    const file = spelled(context, sibling.file);
    const text = context.effects.readFile(path.join(context.root, file)) ?? '';

    if (text.includes(sibling.title) && isRequestTest(file, text)) {
      return `\nSibling: ${file} › ${sibling.title}`;
    }
  }

  logEvent(context, {
    behavior,
    kind: 'writer-no-sibling',
    reason: sibling === undefined ? 'none named' : 'rejected',
    ...(sibling !== undefined && {sibling}),
  });

  return '';
};
