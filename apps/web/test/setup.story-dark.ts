/* eslint-disable no-console -- the setup wraps console.error to fail a story that logs one */
import {afterEach, beforeEach, expect} from 'vitest';

// The checks the dark story project adds to each story's own play, tests and
// axe scan: no console or page error while it ran, the dark theme really
// applied, and (for a base story) something rendered, since an empty story
// scans as a clean page.

type StoryUnderTest = {
  id: string;
  parameters: {
    storyScan?: {
      rendersDocument?: boolean;
      /** The story renders nothing by design, so its content goes unchecked. */
      rendersNothing?: boolean;
      /** The story shows a toast, held to a visible toast instead of canvas content. */
      rendersToast?: boolean;
    };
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

const hasContent = (root: Element): boolean =>
  root.textContent.trim() !== '' ||
  root.querySelector(
    'svg, img, input, select, textarea, button, canvas, video, hr, [role]'
  ) !== null;

const isVisible = (element: Element): boolean =>
  element.checkVisibility({opacityProperty: true, visibilityProperty: true});

// The story's canvas is the first element its run appends to the body: the
// story runner creates it before anything renders, so it precedes any portal.
const findCanvas = (): Element | undefined =>
  [...document.body.children].find(
    (child) => !bodyChildrenBeforeStory.has(child)
  );

// A page story is empty until its route loader answers. The bound stays under
// the browser projects' 30 second hook timeout, so a story still empty at the
// end fails with its own message.
const CONTENT_TIMEOUT = 10_000;

const expectStoryHasContent = async ({
  id,
  parameters,
}: StoryUnderTest): Promise<void> => {
  const {rendersNothing, rendersToast} = parameters.storyScan ?? {};

  // A toast renders into a portal on the body, outside the canvas.
  if (rendersToast) {
    await expect
      .poll(
        () =>
          [...document.querySelectorAll('[data-slot="toast"]')].some(isVisible),
        {message: `story ${id} shows a toast`, timeout: CONTENT_TIMEOUT}
      )
      .toBe(true);

    return;
  }

  if (rendersNothing) return;

  await expect
    .poll(
      () => {
        const canvas = findCanvas();

        return canvas !== undefined && hasContent(canvas);
      },
      {
        message: `story ${id} rendered no content. If it shows only a toast, set \`storyScan: {rendersToast: true}\` in its parameters; if it renders nothing by design, set \`storyScan: {rendersNothing: true}\``,
        timeout: CONTENT_TIMEOUT,
      }
    )
    .toBe(true);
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

const expectNoProblems = () => {
  expect(problems, 'errors while the story rendered').toEqual([]);
};

const expectStoryRanCleanInDark = async (
  story: StoryUnderTest
): Promise<void> => {
  expect(document.documentElement, 'dark class on <html>').toHaveClass('dark');
  expectNoProblems();

  // A `.test()` child may close or replace what its story rendered.
  if (story.tags.includes('test-fn')) return;

  await expectStoryHasContent(story);
  // Content that arrived during the wait may have logged an error too.
  expectNoProblems();
};

afterEach(async ({story}: {story?: StoryUnderTest}) => {
  try {
    if (story) await expectStoryRanCleanInDark(story);
  } finally {
    console.error = originalConsoleError;
    window.removeEventListener('error', recordPageError);
  }
});
