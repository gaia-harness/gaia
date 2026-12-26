/**
 * Folding for the quote check: a text folded so a quote the distiller copied
 * matches its source despite case, typography and Unicode form, with each
 * folded offset mapped back to the raw code point it came from, and the words
 * of a folded text.
 */

const isWhitespace = (character: string): boolean => /\s/u.test(character);

// A distiller copying a span may straighten typographic quotes and dashes,
// compose or decompose a character, or change a letter's case; none of those
// changes what the words say. NFKD, not NFKC: composition joins code points,
// while decomposition folds each one alone as its text would, but for the
// order of stacked marks, which `fold` restores. A code point lowercased
// alone never gets the final sigma, so both sigmas fold to one.
const foldCodePoint = (codePoint: string): string =>
  codePoint
    .normalize('NFKD')
    .replaceAll(/[‘’‚‛′]/gu, "'")
    .replaceAll(/[“”„‟″]/gu, '"')
    .replaceAll(/[\u2010\u2011\u2012\u2013\u2014\u2015]/gu, '-')
    .toLowerCase()
    .replaceAll('ς', 'σ');

/**
 * A text folded for the match, whitespace collapsed and trimmed. For each
 * offset of `text` other than a collapsed space, and for its end,
 * `rawOffsets` holds the offset of the raw code point it came from and
 * `runStarts` the code-point offset where the raw run without whitespace
 * holding that code point starts.
 */
export type Folding = {rawOffsets: number[]; runStarts: number[]; text: string};

// One code point at a time, so each folded offset maps back to the raw text,
// the text whose code points the distiller input cuts: folding can make a run
// longer or put a space inside it (U+00A8 folds to a space and a combining
// diaeresis), and a cut can fall inside a grapheme cluster.
export const fold = (text: string): Folding => {
  const folding: Folding = {rawOffsets: [], runStarts: [], text: ''};
  let raw = 0;
  let runStart = 0;
  let spaceAt: number | undefined;

  // Each UTF-16 unit of `character` maps to the raw offset `from`.
  const append = (character: string, from: number): void => {
    const units = {length: character.length};

    folding.text += character;
    folding.rawOffsets.push(...Array.from(units, () => from));
    folding.runStarts.push(...Array.from(units, () => runStart));
  };

  // A whitespace run becomes one space, written only before the next
  // character, so the text is trimmed too.
  const take = (character: string): void => {
    if (isWhitespace(character)) {
      if (folding.text !== '') spaceAt ??= raw;

      return;
    }
    if (spaceAt !== undefined) append(' ', spaceAt);
    spaceAt = undefined;
    append(character, raw);
  };

  for (const codePoint of text) {
    for (const character of foldCodePoint(codePoint)) take(character);
    raw += 1;
    if (isWhitespace(codePoint)) runStart = raw;
  }
  folding.rawOffsets.push(raw);
  folding.runStarts.push(runStart);
  // Decomposing decomposed text only puts stacked marks in canonical order,
  // so the length holds, and the offset of every character but a moved mark.
  folding.text = folding.text.normalize('NFD');

  return folding;
};

// Word segmentation, not spaces, finds words, so a script written without
// spaces between words (Chinese, Japanese, Thai) is counted and bounded too.
const WORDS = new Intl.Segmenter(undefined, {granularity: 'word'});

const GRAPHEMES = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

/** A folded source text with the offsets at the start, inside and at the end of its words. */
export type FoldedText = Folding & {
  ends: Set<number>;
  /** Offsets strictly inside a word. */
  interiors: Set<number>;
  starts: Set<number>;
};

/** A word of a folded text, by its offsets in that text. */
type Word = {end: number; start: number};

// Folded text is decomposed, and word segmentation misreads a voiced kana
// split from its mark, so it reads a copy composed one grapheme cluster at a
// time. A word can end inside a cluster: an Arabic number sign joins the
// character after it. So a cluster left as it is maps every offset back, and one
// that composes maps back its edges and each character other than a mark that it
// can be split before and still compose the same.
export const words = (folded: string): Word[] => {
  const foldedOffsets = new Map<number, number>();
  let composed = '';

  for (const {index, segment} of GRAPHEMES.segment(folded)) {
    const composedSegment = segment.normalize('NFC');

    if (composedSegment === segment) {
      for (let unit = 0; unit < segment.length; unit += 1) {
        foldedOffsets.set(composed.length + unit, index + unit);
      }
    } else {
      foldedOffsets.set(composed.length, index);

      for (const {index: inside} of segment.matchAll(/\P{M}/gu)) {
        const before = segment.slice(0, inside).normalize('NFC');
        const after = segment.slice(inside).normalize('NFC');

        if (before + after === composedSegment) {
          foldedOffsets.set(composed.length + before.length, index + inside);
        }
      }
    }
    composed += composedSegment;
  }
  foldedOffsets.set(composed.length, folded.length);

  return [...WORDS.segment(composed)].flatMap(
    ({index, isWordLike, segment}) => {
      const start = foldedOffsets.get(index);
      const end = foldedOffsets.get(index + segment.length);

      return isWordLike === true && start !== undefined && end !== undefined ?
          [{end, start}]
        : [];
    }
  );
};

/** `text` folded, with the offsets at the start, inside and at the end of its words. */
export const foldedText = (text: string): FoldedText => {
  const folding = fold(text);
  const found = words(folding.text);

  return {
    ...folding,
    ends: new Set(found.map(({end}) => end)),
    interiors: new Set(
      found.flatMap(({end, start}) =>
        Array.from({length: end - start - 1}, (_, unit) => start + unit + 1)
      )
    ),
    starts: new Set(found.map(({start}) => start)),
  };
};
