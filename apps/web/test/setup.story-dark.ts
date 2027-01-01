/* eslint-disable no-console -- the setup wraps console.error to fail a story that logs one */
import type {TestContext} from 'vitest';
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

const problems: string[] = [];
let currentStory: StoryUnderTest | undefined;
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

beforeEach((context) => {
  currentStory = undefined;
  // The story runner sets `story` on the test context inside the test body and
  // deletes it before afterEach runs, so it is kept when it is set.
  Object.defineProperty(context, 'story', {
    configurable: true,
    get: () => currentStory,
    set: (story: StoryUnderTest) => {
      currentStory = story;
    },
  });
  problems.length = 0;
  bodyChildrenBeforeStory.clear();

  for (const child of document.body.children) {
    bodyChildrenBeforeStory.add(child);
  }

  console.error = (...messages: unknown[]) => {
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

afterEach(({task}: TestContext) => {
  console.error = originalConsoleError;
  window.removeEventListener('error', recordPageError);

  if (currentStory) {
    expectStoryRanCleanInDark(currentStory);

    return;
  }

  // A skipped story never reaches the context, and its state is not `pass`.
  if (task.result?.state === 'pass') {
    throw new Error(
      'The story runner put no `story` on the test context, so none of the dark checks ran. Look for a change in `@storybook/addon-vitest`.'
    );
  }
});
