// A `skeleton` span or a wrapper around a control exists only in the skeleton,
// and an icon's inner shapes only in the content, so neither side counts them.
const COMPARED = '*:not(span.skeleton, .skeleton:has(> *), svg *)';

export const layoutOf = (root: Element): string[] => {
  const {top} = root.getBoundingClientRect();

  return [root, ...root.querySelectorAll(COMPARED)].map((element) => {
    const box = element.getBoundingClientRect();
    // A skeleton stands in for an image or an icon with a `div`.
    const tag =
      element.matches('img, svg') ? 'div' : element.tagName.toLowerCase();

    return `<${tag}> top ${Math.round(box.top - top)} height ${Math.round(box.height)}`;
  });
};
