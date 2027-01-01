/* eslint-disable no-console -- the setup wraps console.error to drop warnings a story declares */
import {afterEach, beforeEach} from 'vitest';
import type {StoryScan} from '../.storybook/story-scan';

export default {};
type StoryContext = {story?: {parameters: {storyScan?: StoryScan}}};

// Development React warns when a story renders a whole Document, since the
// story nests it in a <div> on a live page: <html> inside a <div>, an inline
// script that never runs, and the route stub's empty asset hrefs. None of these
// reach the real app, where the Document is the page. A story that renders one
// sets `storyScan: {rendersDocument: true}`, and only these warnings are
// dropped: they are not printed, and they do not fail the dark story project.
const NESTED_DOCUMENT_WARNINGS = [
  'Encountered a script tag while rendering React component.',
  'An empty string ("") was passed to the %s attribute.',
  'In HTML, %s cannot be a child of <%s>.',
];

let previousConsoleError = console.error;

beforeEach((context: StoryContext) => {
  previousConsoleError = console.error;

  console.error = (...messages: unknown[]) => {
    const [format] = messages;
    // The story runner sets `story` on the test context inside the test body,
    // after beforeEach, so it is read when a warning arrives.
    const isNestedDocumentWarning =
      context.story?.parameters.storyScan?.rendersDocument === true &&
      typeof format === 'string' &&
      NESTED_DOCUMENT_WARNINGS.some((warning) => format.startsWith(warning));

    if (!isNestedDocumentWarning) previousConsoleError(...messages);
  };
});

afterEach(() => {
  console.error = previousConsoleError;
});
