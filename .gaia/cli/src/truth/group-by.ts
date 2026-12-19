/** Rows by key, in the order each key first appears. */
export const groupBy = <Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string
): Map<string, Row[]> => {
  const groups = new Map<string, Row[]>();

  for (const row of rows) {
    const key = keyOf(row);
    const held = groups.get(key);

    if (held === undefined) groups.set(key, [row]);
    else held.push(row);
  }

  return groups;
};
