/** The lines of `from` that `taken` does not hold, a repeated line once for each time `taken` lacks it. */
export const linesLeft = (
  from: readonly string[],
  taken: readonly string[]
): string[] => {
  const available = new Map<string, number>();

  for (const line of taken) {
    available.set(line, (available.get(line) ?? 0) + 1);
  }

  return from.filter((line) => {
    const count = available.get(line) ?? 0;

    if (count > 0) available.set(line, count - 1);

    return count === 0;
  });
};
