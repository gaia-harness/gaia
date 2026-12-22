import {ClockIcon} from 'lucide-react';
import {expect, test} from 'vitest';
import {render} from 'vitest-browser-react';
import {layoutOf} from './same-layout';
import '~/styles/tailwind.css';

// An icon inside a paragraph, where a `div` is invalid HTML, so its stand-in is
// an empty `span`.
const layoutsWithIcon = async (iconClassName: string) => {
  const {container} = await render(
    <>
      <p className="flex gap-1">
        <ClockIcon className={iconClassName} />
        <time>12 May</time>
      </p>
      <p className="flex gap-1">
        <span className="skeleton block size-4" />
        <time>
          <span className="skeleton">Placeholder</span>
        </time>
      </p>
    </>
  );
  const [content, skeleton] = container.children;

  return {content: layoutOf(content), skeleton: layoutOf(skeleton)};
};

test('an empty skeleton span matches the icon it stands in for', async () => {
  const {content, skeleton} = await layoutsWithIcon('size-4');

  expect(skeleton).toEqual(content);
});

test('an icon of another size does not match', async () => {
  const {content, skeleton} = await layoutsWithIcon('size-5');

  expect(skeleton).not.toEqual(content);
});
