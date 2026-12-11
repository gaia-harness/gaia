/** The heading of the PR body section a maintainer approved word for word. */
const APPROVED_WORDING_HEADING = '## Approved wording';

// The index of the first line outside a fenced block that `matches`, or -1.
const firstUnfenced = (
  lines: readonly string[],
  matches: (line: string) => boolean
): number => {
  let fence: string | undefined;

  return lines.findIndex((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];

    if (fence === undefined) {
      fence = mark;

      return matches(line);
    }

    if (mark?.startsWith(fence) === true && line.trim() === mark) {
      fence = undefined;
    }

    return false;
  });
};

const isApprovedWordingHeading = (line: string): boolean =>
  line.trimEnd().toLowerCase() === APPROVED_WORDING_HEADING.toLowerCase();

/**
 * The PR body's approved-wording section, verbatim, up to the next level-two
 * heading; empty when the body has none. The heading matches in any case, and
 * not inside a fenced block, where it is a sample.
 */
export const approvedWording = (description: string): string => {
  const lines = description.split('\n');
  const start = firstUnfenced(lines, isApprovedWordingHeading);

  if (start === -1) return '';

  const rest = lines.slice(start + 1);
  const end = firstUnfenced(rest, (line) => line.startsWith('## '));

  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
};
