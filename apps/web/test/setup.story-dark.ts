/* eslint-disable no-console -- the setup wraps console.error to fail a story that logs one */
import {afterEach, beforeEach, expect} from 'vitest';
import type {StoryScan} from '../.storybook/story-scan';
import {hasRendered, isPending} from '../.storybook/story-scan';

// The checks the dark story project adds to each story's own play, tests and
// axe scan: no console or page error while it ran, the dark theme really
// applied, and (for a base story) something rendered with no undeclared busy
// region left, since an empty story scans as a clean page and a busy one hides
// its loaded content from the scan.

type StoryUnderTest = {
  id: string;
  parameters: {
    storyScan?: StoryScan;
  };
  tags: string[];
};

// Development React warns when a story renders a whole Document, since the
// story nests it in a <div> on a live page: <html> inside a <div>, an inline
// script that never runs, and the route stub's empty asset hrefs. None of these
// reach the real app, where the Document is the page. A story that renders one
// sets `storyScan: {rendersDocument: true}` and only these warnings pass.
const NESTED_DOCUMENT_WARNINGS = [
  'Encountered a script tag while rendering React component.',
  'An empty string ("") was passed to the %s attribute.',
  'In HTML, %s cannot be a child of <%s>.',
];

const problems: string[] = [];
// The story runner sets `story` on the test context inside the test body,
// after beforeEach, so the context is kept and read when a warning arrives.
let currentContext: {story?: StoryUnderTest} = {};
const bodyChildrenBeforeStory = new Set<Element>();
const originalConsoleError = console.error;

const recordPageError = (event: ErrorEvent) => {
  problems.push(`pageerror: ${event.message}`);
};

// The story's canvas is the first element its run appends to the body: the
// story runner creates it before anything renders, so it precedes any portal.
const findCanvas = (): Element | undefined =>
  [...document.body.children].find(
    (child) => !bodyChildrenBeforeStory.has(child)
  );

// The preview's `waitForContent` has already waited for a slow loader.
const expectStoryHasContent = ({
  id,
  parameters: {storyScan},
}: StoryUnderTest) => {
  const canvas = findCanvas();
  const isRendered = hasRendered(canvas, storyScan);

  expect(
    isPending(canvas, storyScan),
    `story ${id} still shows an \`aria-busy="true"\` region, so its loaded content was not scanned. If it is busy by design, set \`storyScan: {rendersBusy: true}\` in its parameters`
  ).toBe(false);

  if (storyScan?.rendersToast) {
    expect(isRendered, `story ${id} shows a toast`).toBe(true);

    return;
  }

  expect(
    isRendered,
    `story ${id} rendered no content. If it shows only a toast, set \`storyScan: {rendersToast: true}\` in its parameters; if it renders nothing by design, set \`storyScan: {rendersNothing: true}\``
  ).toBe(true);
};

beforeEach((context: {story?: StoryUnderTest}) => {
  currentContext = context;
  problems.length = 0;
  bodyChildrenBeforeStory.clear();

  for (const child of document.body.children) {
    bodyChildrenBeforeStory.add(child);
  }

  console.error = (...messages: unknown[]) => {
    const [format] = messages;
    const isNestedDocumentWarning =
      currentContext.story?.parameters.storyScan?.rendersDocument === true &&
      typeof format === 'string' &&
      NESTED_DOCUMENT_WARNINGS.some((warning) => format.startsWith(warning));

    if (!isNestedDocumentWarning)
      problems.push(`console error: ${messages.map(String).join(' ')}`);
    originalConsoleError(...messages);
  };
  window.addEventListener('error', recordPageError);
});

const expectStoryRanCleanInDark = (story: StoryUnderTest) => {
  expect(document.documentElement, 'dark class on <html>').toHaveClass('dark');
  expect(problems, 'errors while the story rendered').toEqual([]);

  // A `.test()` child may close or replace what its story rendered.
  if (!story.tags.includes('test-fn')) expectStoryHasContent(story);
};

afterEach(({story}: {story?: StoryUnderTest}) => {
  console.error = originalConsoleError;
  window.removeEventListener('error', recordPageError);

  if (story) expectStoryRanCleanInDark(story);
});
