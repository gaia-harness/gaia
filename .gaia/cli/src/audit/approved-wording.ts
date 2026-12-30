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

type Span = {end: number; start: number};

// The lines of the first section under `heading`, its heading line at `start`,
// up to the next level-two heading. The heading matches in any case, and not
// inside a fenced block, where it is a sample.
const sectionSpan = (
  lines: readonly string[],
  heading: string
): Span | undefined => {
  const start = firstUnfenced(
    lines,
    (line) => line.trimEnd().toLowerCase() === heading.toLowerCase()
  );

  if (start === -1) return undefined;

  const length = firstUnfenced(lines.slice(start + 1), (line) =>
    line.startsWith('## ')
  );

  return {end: length === -1 ? lines.length : start + 1 + length, start};
};

/** The PR body's section under `heading`, verbatim; empty when the body has none. */
export const bodySection = (description: string, heading: string): string => {
  const lines = description.split('\n');
  const span = sectionSpan(lines, heading);

  return span === undefined ? '' : (
      lines
        .slice(span.start + 1, span.end)
        .join('\n')
        .trim()
    );
};

/** The PR body without any section under `heading`. */
export const withoutSection = (
  description: string,
  heading: string
): string => {
  const kept: string[] = [];
  let lines = description.split('\n');
  let span = sectionSpan(lines, heading);

  while (span !== undefined) {
    kept.push(...lines.slice(0, span.start));
    lines = lines.slice(span.end);
    span = sectionSpan(lines, heading);
  }

  return [...kept, ...lines].join('\n').trim();
};
