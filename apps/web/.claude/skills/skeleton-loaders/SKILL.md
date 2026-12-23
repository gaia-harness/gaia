---
name: skeleton-loaders
description: Builds skeleton loading states that are pixel-perfect matches of real content. Use this skill whenever adding loading states to components, building skeletons for async data, handling pending loader states in route transitions, or implementing the shimmer animation pattern. Also trigger when the user asks about preventing layout shift during data fetching.
---

# Skeleton Loaders

A skeleton takes exactly the space the real content will take, so nothing moves when the content arrives. Build it from the real component's own elements and layout classes, never from boxes with guessed `h-*` and `w-*` values.

## Build it

Copy the real component's markup into `<name>-skeleton/index.tsx` in its folder, then replace what loads. The `skeleton` utility (`app/styles/tailwind.css`) draws the bar, waits 200ms before showing so a fast load never flashes, and stops moving under reduced motion. The skeleton holds its space from the first render, so never delay it with state or return `null` first.

- **Text**: keep the element and its font classes, and put `skeleton` on a `<span>` inside it. On the element itself the bar fills the whole container, and wrapped text becomes one block instead of one bar per line.
  - Static text uses the real `t()` value.
  - Dynamic text uses a constant placeholder that wraps onto as many lines as a typical value.
- **Avatars, images and icons**: an empty `div` with the real size classes plus `skeleton`. Inside a `<p>`, where a `div` is invalid HTML, use `<span className="skeleton block ..." />`.
- **Controls** (`Button`, `Input`): wrap the real control, with `className="invisible"`, in a `div` with `skeleton` and the control's radius. Size the wrapper as the control is sized, because the layout test does not compare widths: `w-full` around an `Input`, `w-fit` around a `Button` that its parent does not stretch.

```tsx
const NAME = 'Placeholder';

<h2 className="text-lg font-bold">
  <span className="skeleton">{NAME}</span>
</h2>
<div className="skeleton size-14 shrink-0 rounded-full" />
```

## Accessibility

Set `aria-hidden={true}` and `inert={true}` on the skeleton's root. The region that receives the content carries `aria-busy={true}` while loading. It may also hold a visually hidden `role="status"` message, but never that message alone: the story checks wait only for a busy region to clear, so they would check the skeleton as if it were the loaded page.

The dark story check fails a story that still shows a busy region after 10 seconds. A story that keeps one on screen on purpose sets `parameters: {storyScan: {rendersBusy: true}}`.

## Prove it matches

The skeleton's story renders the real component, with typical data, beside the skeleton at the same width, and a `.test()` compares them:

```tsx
MatchesContent.test('matches the real card', async ({canvasElement}) => {
  const [content, skeleton] = canvasElement.querySelectorAll('section');

  await expect(layoutOf(skeleton)).toEqual(layoutOf(content));
});
```

`layoutOf` (`test/same-layout.ts`) lists each element's tag, vertical position and height, so changing any of these in the component without its skeleton fails. It does not compare widths, because dynamic text differs.
