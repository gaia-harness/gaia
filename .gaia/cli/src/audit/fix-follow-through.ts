/**
 * The follow-through a fix may make past its finding's file, tests and direct
 * callers: a wiki page whose text the fix may make false, and a test that
 * imports a direct caller.
 */
import {listHead, readHead} from './fix-head.js';
import {
  callsFile,
  hasPath,
  hasWord,
  importedModules,
  isSharedName,
} from './names-file.js';
import type {FlowContext} from './state.js';
import {isTestFile} from './tier.js';

const WIKI_PAGE = /^wiki\/.+\.md$/;

/** What a changed file is judged against: its HEAD text, the fix's anchors and the literals the neighbours listing holds each file for. */
export type FollowThroughFacts = {
  anchors: readonly string[];
  listed: ReadonlyMap<string, readonly string[]>;
  text: string;
};

// The shortest trailing spelling of `anchor` that no other tracked file ends
// with; a name many folders share takes its folder even when unique. Undefined
// when every trailing spelling is shared, leaving only the whole path.
const citedName = (
  anchor: string,
  tracked: readonly string[]
): string | undefined => {
  const segments = anchor.split('/');
  const shortest =
    isSharedName(anchor) || segments.at(-1) === 'package.json' ? 2 : 1;

  return segments
    .map((_, index) => segments.slice(index).join('/'))
    .toReversed()
    .slice(shortest - 1)
    .find((name) =>
      tracked.every(
        (file) => file === anchor || !`/${file}`.endsWith(`/${name}`)
      )
    );
};

// A page cites a module by its bare name as often as by its path. A page that
// only describes the changed behavior is found through the neighbours listing,
// which covers the whole pull request's diff, so the page counts only for a
// literal an anchor itself holds; a page neither reaches stays out.
const isWikiFollowThrough = (
  context: FlowContext,
  page: string,
  {anchors, listed, text}: FollowThroughFacts
): boolean => {
  if (!WIKI_PAGE.test(page)) return false;

  const literals = listed.get(page) ?? [];
  const isDescribing =
    literals.length > 0 &&
    anchors.some((anchor) => {
      const anchorText = readHead(context, anchor);

      return (
        anchorText !== undefined &&
        literals.some((literal) => hasWord(anchorText, literal))
      );
    });

  if (isDescribing) return true;

  const tracked = listHead(context);

  return anchors.some((anchor) => {
    const name = citedName(anchor, tracked);

    return hasPath(text, anchor) || (name !== undefined && hasWord(text, name));
  });
};

// A test that reaches an anchor through a module that imports it tests that
// caller, so a change to the caller's behavior can make it false.
const isCallerTest = (
  context: FlowContext,
  test: string,
  {anchors, text}: FollowThroughFacts
): boolean =>
  (isTestFile(test) || test.includes('/__tests__/')) &&
  importedModules(text, test, listHead(context)).some((module) => {
    const moduleText = readHead(context, module);

    return (
      moduleText !== undefined &&
      anchors.some((anchor) =>
        callsFile(
          moduleText,
          {importer: module, readText: (file) => readHead(context, file)},
          anchor
        )
      )
    );
  });

/**
 * Whether `file`, whose text at HEAD is `text`, is follow-through of a fix
 * whose budget is anchored on `anchors`; `listed` holds each file the fixer's
 * neighbours listing names, with the literals its lines name.
 */
export const isFollowThrough = (
  context: FlowContext,
  file: string,
  facts: FollowThroughFacts
): boolean =>
  isWikiFollowThrough(context, file, facts) ||
  isCallerTest(context, file, facts);
