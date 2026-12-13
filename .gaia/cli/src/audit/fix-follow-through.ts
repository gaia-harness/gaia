/**
 * The follow-through a Critical or Major fix may make past its finding's file,
 * tests and direct callers: a wiki page whose text the fix may make false, and
 * a test that imports a direct caller.
 */
import path from 'node:path';
import {listHead, readHead} from './fix-head.js';
import {
  hasPath,
  hasWord,
  importedModules,
  isSharedName,
  namesFile,
} from './names-file.js';
import type {FlowContext} from './state.js';
import {isTestFile} from './tier.js';

const WIKI_PAGE = /^wiki\/.+\.md$/;

/** What a changed file is judged against: its HEAD text, the fix's anchors and the neighbours listing's files. */
export type FollowThroughFacts = {
  anchors: readonly string[];
  listed: ReadonlySet<string>;
  text: string;
};

// The shortest spelling that points at `anchor`: a name many folders share
// takes its folder.
const citedName = (anchor: string): string => {
  const base = path.posix.basename(anchor);

  return isSharedName(anchor) || base === 'package.json' ?
      `${path.posix.basename(path.posix.dirname(anchor))}/${base}`
    : base;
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
      (anchor) => hasPath(text, anchor) || hasWord(text, citedName(anchor))
    ));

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
