import {useLoaderData} from 'react-router';
import {expect, test, vi} from 'vitest';
import preview from '../.storybook/preview';
import stubs from './stubs';

const LATE_LOADER_MS = 300;

const LatePage = () => <div role="img">{useLoaderData<null>()}</div>;

const meta = preview.meta({
  component: LatePage,
  decorators: [
    stubs.reactRouter({
      loader: async () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve(null);
          }, LATE_LOADER_MS);
        }),
    }),
  ],
  title: 'Fixtures/Late page',
});

const Late = meta.story({});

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
