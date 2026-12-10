/** The heading of the PR body section a maintainer approved word for word. */
const APPROVED_WORDING_HEADING = '## Approved wording';

// The index of the first level-two heading outside a fenced block, or -1.
const nextHeading = (lines: readonly string[]): number => {
  let fence: string | undefined;

  return lines.findIndex((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];

    if (fence === undefined) {
      fence = mark;

      return line.startsWith('## ');
    }

    if (mark?.startsWith(fence) === true && line.trim() === mark) {
      fence = undefined;
    }

    return false;
  });
};

/**
 * The PR body's approved-wording section, verbatim, up to the next level-two
 * heading; empty when the body has none.
 */
export const approvedWording = (description: string): string => {
  const lines = description.split('\n');
  const start = lines.findIndex(
    (line) => line.trimEnd() === APPROVED_WORDING_HEADING
  );

  if (start === -1) return '';

  const rest = lines.slice(start + 1);
  const end = nextHeading(rest);

  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim();
};
