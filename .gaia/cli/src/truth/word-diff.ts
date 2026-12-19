/** Which words two versions of a passage do not share. */

export type WordPart = {isChanged: boolean; text: string};

/** Words, and the space between them, so nothing of the text is lost. */
const tokensOf = (text: string): string[] => text.match(/\s+|\S+/g) ?? [];

/** For each pair of positions, how many tokens the rest of both texts share. */
const sharedLengths = (
  old: readonly string[],
  next: readonly string[]
): number[][] => {
  const lengths = Array.from({length: old.length + 1}, () =>
    Array.from({length: next.length + 1}, () => 0)
  );

  for (let oldAt = old.length - 1; oldAt >= 0; oldAt -= 1) {
    for (let newAt = next.length - 1; newAt >= 0; newAt -= 1) {
      lengths[oldAt]![newAt] =
        old[oldAt] === next[newAt] ?
          lengths[oldAt + 1]![newAt + 1]! + 1
        : Math.max(lengths[oldAt + 1]![newAt]!, lengths[oldAt]![newAt + 1]!);
    }
  }

  return lengths;
};

const join = (parts: readonly WordPart[]): WordPart[] => {
  const joined: WordPart[] = [];

  for (const {isChanged, text} of parts) {
    const last = joined.at(-1);

    if (last?.isChanged === isChanged) last.text += text;
    else joined.push({isChanged, text});
  }

  return joined;
};

/** Both texts whole, each split into the parts the other has and the parts it lacks. */
export const diffWords = (
  oldText: string,
  newText: string
): {new: WordPart[]; old: WordPart[]} => {
  const old = tokensOf(oldText);
  const next = tokensOf(newText);
  const lengths = sharedLengths(old, next);
  const oldParts: WordPart[] = [];
  const newParts: WordPart[] = [];
  let oldAt = 0;
  let newAt = 0;

  while (oldAt < old.length || newAt < next.length) {
    const left = old[oldAt];
    const right = next[newAt];

    if (left !== undefined && left === right) {
      oldParts.push({isChanged: false, text: left});
      newParts.push({isChanged: false, text: right});
      oldAt += 1;
      newAt += 1;
    } else if (
      right === undefined ||
      (left !== undefined &&
        lengths[oldAt + 1]![newAt]! >= lengths[oldAt]![newAt + 1]!)
    ) {
      oldParts.push({isChanged: true, text: left ?? ''});
      oldAt += 1;
    } else {
      newParts.push({isChanged: true, text: right});
      newAt += 1;
    }
  }

  return {new: join(newParts), old: join(oldParts)};
};
