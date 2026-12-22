import {useLoaderData} from 'react-router';
import {expect, test, vi} from 'vitest';
import preview from '../.storybook/preview';
import type {StoryScan} from '../.storybook/story-scan';
import {hasRendered, isPending, waitForContent} from '../.storybook/story-scan';
import stubs from './stubs';

const LATE_LOADER_MS = 300;

type SkippedStory = {
  abortSignal?: AbortSignal;
  storyScan?: StoryScan;
  tags?: string[];
};

const LatePage = () => <div role="img">{useLoaderData<null>()}</div>;

const LoadingFallback = () => (
  <section aria-busy={true}>
    <p role="status">Loading</p>
  </section>
);

const lateLoader = async () =>
  new Promise((resolve) => {
    setTimeout(() => {
      resolve(null);
    }, LATE_LOADER_MS);
  });

const meta = preview.meta({
  component: LatePage,
  decorators: [stubs.reactRouter({loader: lateLoader})],
  title: 'Fixtures/Late page',
});

const Late = meta.story({});

const fallbackMeta = preview.meta({
  component: LatePage,
  decorators: [
    stubs.reactRouter({
      route: {HydrateFallback: LoadingFallback, loader: lateLoader},
    }),
  ],
  title: 'Fixtures/Late page behind a fallback',
});

const LateBehindFallback = fallbackMeta.story({});

const busyMeta = preview.meta({
  component: LoadingFallback,
  parameters: {storyScan: {rendersBusy: true}},
  title: 'Fixtures/Busy by design',
});

const Busy = busyMeta.story({});

test('the accessibility scan reads a page whose loader answers late', async () => {
  const addReport = vi.fn<(report: unknown) => void>();

  await Late.run({reporting: {addReport, reports: []}});

  expect(addReport).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      result: expect.objectContaining({
        violations: [expect.objectContaining({id: 'role-img-alt'})],
      }),
      type: 'a11y',
    })
  );
});

test('the accessibility scan reads the page that replaces a HydrateFallback', async () => {
  const addReport = vi.fn<(report: unknown) => void>();

  await LateBehindFallback.run({reporting: {addReport, reports: []}});

  expect(addReport).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      result: expect.objectContaining({
        violations: [expect.objectContaining({id: 'role-img-alt'})],
      }),
      type: 'a11y',
    })
  );
});

test('a fallback is pending unless its story is busy by design', () => {
  const canvas = document.createElement('div');
  canvas.innerHTML = '<section aria-busy="true">Loading</section>';

  expect(isPending(canvas)).toBe(true);
  expect(isPending(canvas, {rendersBusy: true})).toBe(false);
});

// The timeout is under the content wait, so waiting on the region fails here.
test(
  'a story that is busy by design is scanned without waiting',
  {timeout: 9000},
  async () => {
    const addReport = vi.fn<(report: unknown) => void>();

    await Busy.run({reporting: {addReport, reports: []}});

    expect(addReport).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({type: 'a11y'})
    );
  }
);

// The timeout is under the content wait, so waiting on the empty canvas fails here.
test.each([
  ['renders nothing by design', {storyScan: {rendersNothing: true}}],
  ['is a .test() child', {tags: ['test-fn']}],
  ['was aborted', {abortSignal: AbortSignal.abort()}],
])(
  'an empty story that %s is not waited for',
  {timeout: 5000},
  async (_name, {abortSignal, storyScan, tags = []}: SkippedStory) => {
    await expect(
      waitForContent({
        abortSignal: abortSignal ?? new AbortController().signal,
        canvasElement: document.createElement('div'),
        parameters: {storyScan},
        tags,
      })
    ).resolves.toBeUndefined();
  }
);

test('a toast story is waited for until its toast is visible', async () => {
  const toast = document.createElement('div');
  toast.dataset.slot = 'toast';
  toast.textContent = 'Saved';
  toast.style.opacity = '0';
  document.body.append(toast);

  setTimeout(() => {
    toast.style.opacity = '1';
  }, LATE_LOADER_MS);

  await waitForContent({
    abortSignal: new AbortController().signal,
    canvasElement: document.createElement('div'),
    parameters: {storyScan: {rendersToast: true}},
    tags: [],
  });

  expect(toast).toHaveStyle({opacity: '1'});
  toast.remove();
});

test('the wait for an empty story ends at its bound and leaves it unrendered', async () => {
  vi.useFakeTimers({toFake: ['performance', 'setTimeout']});

  const canvas = document.createElement('div');
  const isDone = vi.fn<() => void>();
  const waiting = waitForContent({
    abortSignal: new AbortController().signal,
    canvasElement: canvas,
    parameters: {},
    tags: [],
  }).then(isDone);

  await vi.advanceTimersByTimeAsync(9000);

  expect(isDone).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(2000);

  expect(isDone).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(hasRendered(canvas)).toBe(false);

  await waiting;
  vi.useRealTimers();
});
