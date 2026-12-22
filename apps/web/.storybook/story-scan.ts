/** How a story tells the scans what it renders, as its `storyScan` parameter. */
export type StoryScan = {
  /** The story shows an `aria-busy` region on purpose: nothing waits for it to clear, and the dark check does not fail the story for it. */
  rendersBusy?: boolean;
  rendersDocument?: boolean;
  /** The story renders nothing by design, so its content goes unchecked. */
  rendersNothing?: boolean;
  /** The story shows a toast, held to a visible toast instead of canvas content. */
  rendersToast?: boolean;
};

type RenderedStory = {
  abortSignal: AbortSignal;
  canvasElement: Element;
  parameters: {storyScan?: StoryScan};
  tags: string[];
};

// A page story is empty, or shows its `HydrateFallback`, until its route loader
// answers. The bound stays under the browser projects' 30 second test timeout,
// so a story still empty at the end fails the dark project with its own message.
const CONTENT_TIMEOUT = 10_000;
const POLL_INTERVAL = 50;

const hasContent = (root: Element): boolean =>
  root.textContent.trim() !== '' ||
  root.querySelector(
    'svg, img, input, select, textarea, button, canvas, video, hr, [role]'
  ) !== null;

const isVisible = (element: Element): boolean =>
  element.checkVisibility({opacityProperty: true, visibilityProperty: true});

/** Whether the story shows what its `storyScan` parameter says it renders. */
export const hasRendered = (
  canvas: Element | undefined,
  {rendersNothing, rendersToast}: StoryScan = {}
): boolean => {
  // A toast renders into a portal on the body, outside the canvas.
  if (rendersToast) {
    return [...document.querySelectorAll('[data-slot="toast"]')].some(
      isVisible
    );
  }

  return (
    rendersNothing === true || (canvas !== undefined && hasContent(canvas))
  );
};

/**
 * Whether the story still shows a busy region it did not declare. A route's
 * `HydrateFallback` has text of its own, so only that region tells it from the
 * loaded page.
 */
export const isPending = (
  canvas: Element | undefined,
  {rendersBusy}: StoryScan = {}
): boolean =>
  !rendersBusy &&
  canvas !== undefined &&
  canvas.querySelector('[aria-busy="true"]') !== null;

/**
 * Waits up to `CONTENT_TIMEOUT` for the story's content. As the preview's
 * `afterEach` it runs before every addon's, so the accessibility scan does not
 * read a page that is still empty or loading within that bound.
 */
export const waitForContent = async ({
  abortSignal,
  canvasElement,
  parameters,
  tags,
}: RenderedStory): Promise<void> => {
  // A `.test()` child may close or replace what its story rendered.
  if (tags.includes('test-fn')) return;

  const deadline = performance.now() + CONTENT_TIMEOUT;

  while (
    (!hasRendered(canvasElement, parameters.storyScan) ||
      isPending(canvasElement, parameters.storyScan)) &&
    !abortSignal.aborted &&
    performance.now() < deadline
  ) {
    // eslint-disable-next-line no-await-in-loop -- each check waits for the one before it
    await new Promise((resolve) => {
      setTimeout(resolve, POLL_INTERVAL);
    });
  }
};
