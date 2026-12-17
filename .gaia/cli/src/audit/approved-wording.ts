/** The heading of the PR body section a maintainer approved word for word. */
export const APPROVED_WORDING_HEADING = '## Approved wording';

/** The heading of the PR body section that states its author's design choices. */
export const DESIGN_CHOICES_HEADING = '## Design choices';

/**
 * The fence a line opens or closes under CommonMark: at most three spaces of
 * indent, and no backtick after a backtick fence, which is an inline span.
 */
export const fenceMark = (line: string): string | undefined =>
  /^ {0,3}(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1];

// The index of the first line outside a fenced block that `matches`, or -1.
// A fence never closed is read as plain text and the lines after it are read
// again, so one stray line cannot hide the section from the fix check, and the
// fences closed around it still hide their samples.
const firstUnfenced = (
  lines: readonly string[],
  matches: (line: string) => boolean
): number => {
  let fence: string | undefined;
  let openedAt = 0;

  const index = lines.findIndex((line, at) => {
    const mark = fenceMark(line);

    if (fence === undefined) {
      fence = mark;
      openedAt = at;

      return matches(line);
    }

    if (mark?.startsWith(fence) === true && line.trim() === mark) {
      fence = undefined;
    }

    return false;
  });

  if (index !== -1 || fence === undefined) return index;

  const after = firstUnfenced(lines.slice(openedAt + 1), matches);

  return after === -1 ? -1 : openedAt + 1 + after;
};

/**
 * The PR body's section under `heading`, verbatim, up to the next level-two
 * heading; empty when the body has none. The heading matches in any case, and
 * not inside a fenced block, where it is a sample.
 */
export const bodySection = (description: string, heading: string): string => {
  const lines = description.split('\n');
  const start = firstUnfenced(
    lines,
    (line) => line.trimEnd().toLowerCase() === heading.toLowerCase()
  );

  if (start === -1) return '';

  const rest = lines.slice(start + 1);
  const end = firstUnfenced(rest, (line) => line.startsWith('## '));

  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
};
