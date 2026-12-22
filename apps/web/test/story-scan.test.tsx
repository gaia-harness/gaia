import {useLoaderData} from 'react-router';
import {expect, test, vi} from 'vitest';
import preview from '../.storybook/preview';
import stubs from './stubs';

const LATE_LOADER_MS = 300;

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

// The timeout is under the content wait, so waiting on the region fails here.
test(
  'a story that is busy by design is scanned without waiting',
  {timeout: 5000},
  async () => {
    const addReport = vi.fn<(report: unknown) => void>();

    await Busy.run({reporting: {addReport, reports: []}});

    expect(addReport).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({type: 'a11y'})
    );
  }
);
