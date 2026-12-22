// A `skeleton` span around text or a wrapper around a control exists only in
// the skeleton, and an icon's inner shapes only in the content, so neither
// side counts them.
const COMPARED = '*:not(span.skeleton:not(:empty), .skeleton:has(> *), svg *)';

export const layoutOf = (root: Element): string[] => {
  const {top} = root.getBoundingClientRect();

  return [root, ...root.querySelectorAll(COMPARED)].map((element) => {
    const box = element.getBoundingClientRect();
    // A skeleton stands in for an image or an icon with an empty box.
    const tag =
      element.matches('img, svg, span.skeleton') ? 'div' : (
        element.tagName.toLowerCase()
      );

    return `<${tag}> top ${Math.round(box.top - top)} height ${Math.round(box.height)}`;
  });
};
