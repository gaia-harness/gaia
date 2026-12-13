/**
 * The follow-through a Critical or Major fix may make past its finding's file,
 * tests and direct callers: a wiki page whose text the fix may make false, and
 * a test that imports a direct caller.
 */
import path from 'node:path';
import {hasPath, hasWord, namesFile, relativeImports} from './names-file.js';
import type {FlowContext} from './state.js';
import {showAt} from './step-helpers.js';
import {isTestFile} from './tier.js';

const WIKI_PAGE = /^wiki\/.+\.md$/;

/** What a changed file is judged against: its HEAD text, the fix's anchors and the neighbours listing's files. */
export type FollowThroughFacts = {
  anchors: readonly string[];
  listed: ReadonlySet<string>;
  text: string;
};

// A page cites a module by its bare name as often as by its path. A page that
// only describes the changed behavior is found through the neighbours listing,
// which holds the prose that names the literals the pull request's diff
// touches; a page neither reaches stays out.
const isWikiFollowThrough = (
  page: string,
  {anchors, listed, text}: FollowThroughFacts
): boolean =>
  WIKI_PAGE.test(page) &&
  (listed.has(page) ||
    anchors.some(
      (anchor) =>
        hasPath(text, anchor) || hasWord(text, path.posix.basename(anchor))
    ));

// A test that reaches an anchor through a module that imports it tests that
// caller, so a change to the caller's behavior can make it false.
const isCallerTest = (
  context: FlowContext,
  test: string,
  {anchors, text}: FollowThroughFacts
): boolean =>
  (isTestFile(test) || test.includes('/__tests__/')) &&
  relativeImports(text, test).some((module) => {
    const moduleText = showAt(context, 'HEAD', module);

    return (
      moduleText !== undefined &&
      anchors.some((anchor) => namesFile(moduleText, module, anchor))
    );
  });

/**
 * Whether `file`, whose text at HEAD is `text`, is follow-through of a fix
 * whose budget is anchored on `anchors`; `listed` holds the files the fixer's
 * neighbours listing names.
 */
export const isFollowThrough = (
  context: FlowContext,
  file: string,
  facts: FollowThroughFacts
): boolean =>
  isWikiFollowThrough(file, facts) || isCallerTest(context, file, facts);
