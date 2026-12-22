/**
 * Answer machinery for `gaia-maintainer release manifest`.
 *
 * The distribution boundary is asymmetric. Withholding a file leaves
 * evidence (a line in `.gaia/release-exclude`); shipping one leaves nothing
 * at all, because shipping is what happens when nobody does anything. So at
 * regeneration time "the maintainer considered this and chose to ship it"
 * and "the maintainer never saw it" are byte-identical states.
 *
 * These pure functions break the tie: every file that would newly ship must
 * carry an explicit answer (`--ship` or `--withhold`) before the CLI will
 * produce a manifest in any output mode. `--allow-undecided` waives the
 * exact-cover requirement, and nothing else.
 *
 * `--withdraw` is the one answer aimed at a file that already ships: it moves
 * a manifest path behind the boundary through the same exclude-line writer a
 * withhold uses, so a re-audit can reverse an earlier ship decision without a
 * hand edit of `.gaia/release-exclude`.
 *
 * Nothing here touches the filesystem, and nothing here imports from
 * `manifest.ts` (no cycle).
 */

export type AnswerError = {
  code: AnswerErrorCode;
  message: string;
  paths: readonly string[];
};

export type AnswerErrorCode =
  | 'answer_not_missing'
  | 'duplicate_answer'
  | 'unanswered_paths'
  | 'unknown_category'
  | 'withdraw_not_shipped'
  | 'withhold_metacharacter'
  | 'withhold_reason_invalid';

export type AnswerSet = {
  allowUndecided: boolean;
  ships: readonly string[];
  /** Already-shipped paths to move behind the boundary; same record as a withhold. */
  withdraws: readonly WithholdAnswer[];
  withholds: readonly WithholdAnswer[];
};

export type ExcludeCategory = {
  /** 0-based index of the `# --- N. title ---` line within the split text. */
  headerLineIndex: number;
  number: number;
  title: string;
};

export type WithholdAnswer = {
  category: number;
  path: string;
  reason: string;
};

const CATEGORY_HEADER = /^# --- (\d+)\. (.+?) ---\s*$/;

/**
 * Characters rejected in a withhold path. `validateExcludeText` in
 * `manifest.ts` refuses a boundary line carrying any of them, so such a path
 * would fail the manifest build instead of masking its file.
 *
 * `.`, `+`, `-`, `_`, `~`, `@`, `,`, `!`, and `=` are deliberately allowed:
 * both release-exclude consumers (the regex compiler in `manifest.ts`, which
 * `release.yml` reaches through `release exclude-regex`, and the distribution
 * harness's literal test) escape `.` and `+` identically, and React Router's generated `+types` directories
 * and an adopter's own paths can carry a `+`. Over-rejecting them would make
 * a legitimate file unwithholdable.
 */
const REJECTED_PATH_CHARACTERS = [
  '(',
  ')',
  '*',
  '?',
  '[',
  '\\',
  ']',
  '^',
  '{',
  '|',
  '}',
  '$',
];

/**
 * True when `value` carries a C0 control character, which a withhold path may
 * never do. Two distinct hazards share the class, and an interior SPACE is
 * outside it (see `isRejectedWithholdPath`):
 *
 * - A line break ends the exclude line. The CLI renders the path as its own
 *   line in `.gaia/release-exclude`, so an embedded newline emits a SECOND,
 *   uncommented line that membership never inspected: the same hazard
 *   `isRejectedReason` guards on the reason text.
 * - Every other C0 character, a tab among them, is C-quoted by a bare
 *   `git ls-files` (`a<TAB>b.md` lists as `"a\tb.md"`) and NOT by the
 *   `ls-files -z` that `manifest.ts` and the release staging both read. No
 *   caller therefore sees a quoted spelling, and rejecting the character here
 *   is defence in depth against a path-listing read regressing to the bare
 *   form, which would mask the file for exactly one of the two and reopen the
 *   manifest-versus-staging disagreement this gate exists to prevent.
 *
 * **This covers the C0 subset of that second hazard and not the whole of it.**
 * Git also C-quotes `0x7f`, a double quote, and every non-ASCII byte under the
 * default `core.quotePath`, and none of those is rejected here or by
 * `REJECTED_PATH_CHARACTERS`. Widening the rejection is the wrong repair: it
 * would make a legitimately-named accented `wiki/` page unwithholdable, which
 * is the same over-rejection that made this gate refuse a space. Reading the
 * NUL stream is what keeps a quoted spelling away from every caller; a line
 * break still has to be refused here whatever the reader does, which is why
 * that repair leaves this helper standing rather than replacing it.
 */
const hasControlCharacter = (value: string): boolean => {
  // Indexed rather than spread or split: every control character is a lone
  // code unit below 0x20, so decomposing the whole string buys nothing. An
  // index landing inside a surrogate pair yields a value far above 0x20, so
  // the comparison is unaffected by where the pair starts.
  for (let index = 0; index < value.length; index += 1) {
    if ((value.codePointAt(index) ?? 0x20) < 0x20) return true;
  }

  return false;
};

/**
 * True when `value` carries a character from `REJECTED_PATH_CHARACTERS`. The
 * single source of truth for "unsafe exclude-line character", shared by the
 * withhold-answer gate here and by `manifest.ts`'s raw-exclude-text validator
 * (`validateExcludeText`), so a metacharacter is rejected identically whether
 * it arrives via `--withhold` or already sits in the committed boundary file.
 */
export const hasRejectedExcludeMetacharacter = (value: string): boolean =>
  REJECTED_PATH_CHARACTERS.some((character) => value.includes(character));

const uniqueSorted = (paths: readonly string[]): string[] => {
  const unique: string[] = [...new Set(paths)];

  return unique.toSorted((a, b) => a.localeCompare(b));
};

const findDuplicates = (paths: readonly string[]): string[] => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();

  for (const candidate of paths) {
    if (seen.has(candidate)) duplicates.add(candidate);
    seen.add(candidate);
  }

  return uniqueSorted([...duplicates]);
};

/**
 * A withhold value that is empty, comment-shaped, slash-anchored, control-
 * character-bearing, surrounded by whitespace, or metacharacter-bearing.
 *
 * The structural rejections each name a line the boundary file can hold but no
 * tracked path can ever match: `validateExcludeText` accepts `/docs/a.md` and
 * `docs/a/` and compiles both, and reads `#docs/a.md` as a comment, so a
 * withhold spelled any of those ways writes a line that masks nothing. A
 * bracketed path is rejected for parity with that same reader, which throws on
 * it before the compiler runs.
 *
 * **Interior spaces are deliberately allowed**, and the leading/trailing test
 * is written as a trim comparison to mirror `validateExcludeText`'s
 * `normalized !== trimmed` exactly. On whitespace specifically the two
 * validators are one boundary read from two directions, so a space-bearing
 * path this gate refuses to WRITE, that the committed file is happily READ
 * with, is a defect: `wiki/` titles carry spaces and the boundary file already
 * holds such lines. Every consumer treats an exclude line as a literal path,
 * `release exclude-regex` escaping it into an anchored regex that `grep -vE -f`
 * and `rsync --files-from` then apply, and a space is literal in all three. A
 * tab is not, per `hasControlCharacter`.
 */
const isRejectedWithholdPath = (withholdPath: string): boolean =>
  withholdPath.length === 0 ||
  withholdPath.startsWith('#') ||
  withholdPath.startsWith('/') ||
  withholdPath.endsWith('/') ||
  withholdPath !== withholdPath.trim() ||
  hasControlCharacter(withholdPath) ||
  hasRejectedExcludeMetacharacter(withholdPath);

/**
 * The reason is untrusted input the CLI renders into the boundary file as a
 * comment. A newline would make it emit a second, UNCOMMENTED line — a bare
 * subtree-masking entry that membership never inspected, because membership
 * only ever looks at the withhold value.
 */
const isRejectedReason = (reason: string): boolean =>
  reason.trim().length === 0 || reason.includes('\n') || reason.includes('\r');

const parseCategoryLines = (lines: readonly string[]): ExcludeCategory[] =>
  lines.flatMap((line, headerLineIndex) => {
    const match = CATEGORY_HEADER.exec(line);

    if (match === null) return [];

    const [, numberText, title] = match;

    if (numberText === undefined || title === undefined) return [];

    return [{headerLineIndex, number: Number(numberText), title}];
  });

/** Parse `# --- <N>. <title> ---` headers out of a release-exclude body. */
export const parseExcludeCategories = (text: string): ExcludeCategory[] =>
  parseCategoryLines(text.split('\n'));

/**
 * Paths awaiting an answer (`missing`) and paths the committed manifest lists
 * that the current build still ships (`shipped`, the only withdrawable set).
 */
export type ShippingSnapshot = {
  missing: readonly string[];
  shipped: readonly string[];
};

/**
 * Validate the WHOLE answer set against a shipping snapshot. An empty array
 * means the set is valid. Returns every error found, not just the first: a
 * caller who answered three paths wrongly should see all three.
 *
 * Order: membership → withdraw membership → duplicates → metacharacter →
 * reason → category → exact-cover.
 */
export const validateAnswers = (
  answers: AnswerSet,
  snapshot: ShippingSnapshot,
  categories: readonly ExcludeCategory[]
): AnswerError[] => {
  const {missing, shipped} = snapshot;
  const errors: AnswerError[] = [];
  const withholdPaths = answers.withholds.map((withhold) => withhold.path);
  const withdrawPaths = answers.withdraws.map((withdraw) => withdraw.path);
  const answered = [...answers.ships, ...withholdPaths];
  const boundaryAnswers = [...answers.withholds, ...answers.withdraws];
  const boundaryPaths = [...withholdPaths, ...withdrawPaths];
  const missingSet = new Set(missing);
  const shippedSet = new Set(shipped);

  // Membership is what stops a bare directory (`wiki/decisions`) from standing
  // in for its whole subtree: a directory carries no metacharacter, but
  // `missing` holds files, so a directory is never a member of it.
  const notMissing = uniqueSorted(
    answered.filter((candidate) => !missingSet.has(candidate))
  );

  if (notMissing.length > 0) {
    errors.push({
      code: 'answer_not_missing',
      message: `answered path is not awaiting an answer: ${notMissing.join(', ')}`,
      paths: notMissing,
    });
  }

  // `shipped` and `missing` are disjoint by construction, so a newly-shipping
  // path fails here too and is left to --withhold.
  const notShipped = uniqueSorted(
    withdrawPaths.filter((candidate) => !shippedSet.has(candidate))
  );

  if (notShipped.length > 0) {
    errors.push({
      code: 'withdraw_not_shipped',
      message: `withdrawn path is not in the shipped manifest: ${notShipped.join(', ')}`,
      paths: notShipped,
    });
  }

  const duplicates = findDuplicates([...answered, ...withdrawPaths]);

  if (duplicates.length > 0) {
    errors.push({
      code: 'duplicate_answer',
      message: `path answered more than once: ${duplicates.join(', ')}`,
      paths: duplicates,
    });
  }

  const rejectedPaths = uniqueSorted(
    boundaryPaths.filter((candidate) => isRejectedWithholdPath(candidate))
  );

  // Six distinct conditions reach this one branch, and they are not
  // distinguishable from the code alone, so the message names the whole set
  // rather than the metacharacter case the code is spelled for. Naming only
  // that one sends a maintainer hunting for a glob character in a path whose
  // real problem is a leading space.
  if (rejectedPaths.length > 0) {
    errors.push({
      code: 'withhold_metacharacter',
      message: `withhold path is not a bare literal path (empty, comment-shaped, slash-anchored, whitespace-padded, control-character-bearing, or carrying one of ${REJECTED_PATH_CHARACTERS.join('')}): ${rejectedPaths.join(', ')}`,
      paths: rejectedPaths,
    });
  }

  const badReasonPaths = uniqueSorted(
    boundaryAnswers
      .filter((withhold) => isRejectedReason(withhold.reason))
      .map((withhold) => withhold.path)
  );

  if (badReasonPaths.length > 0) {
    errors.push({
      code: 'withhold_reason_invalid',
      message: `withhold reason must be one non-empty line with no newline or carriage return: ${badReasonPaths.join(', ')}`,
      paths: badReasonPaths,
    });
  }

  const knownCategories = new Set(
    categories.map((category) => category.number)
  );
  const unknownCategoryPaths = uniqueSorted(
    boundaryAnswers
      .filter((withhold) => !knownCategories.has(withhold.category))
      .map((withhold) => withhold.path)
  );

  if (unknownCategoryPaths.length > 0) {
    errors.push({
      code: 'unknown_category',
      message: `--category names no numbered release-exclude category: ${unknownCategoryPaths.join(', ')}`,
      paths: unknownCategoryPaths,
    });
  }

  if (answers.allowUndecided) return errors;

  const answeredSet = new Set(answered);
  const unanswered = missing.filter((candidate) => !answeredSet.has(candidate));

  if (unanswered.length > 0) {
    errors.push({
      code: 'unanswered_paths',
      message: `${unanswered.length} file(s) would newly ship with no explicit answer: ${unanswered.join(', ')}`,
      paths: unanswered,
    });
  }

  return errors;
};

/**
 * The line index one past the end of a category's block: the next
 * `# --- N. … ---` header, or EOF for the last category.
 */
const findBlockEnd = (
  lines: readonly string[],
  category: ExcludeCategory
): number => {
  for (
    let index = category.headerLineIndex + 1;
    index < lines.length;
    index += 1
  ) {
    const line = lines[index];

    if (line !== undefined && CATEGORY_HEADER.test(line)) return index;
  }

  return lines.length;
};

const findLastNonBlankLine = (
  lines: readonly string[],
  start: number,
  end: number
): number => {
  let last = start;

  for (let index = start; index < end; index += 1) {
    const line = lines[index];

    if (line !== undefined && line.trim().length > 0) last = index;
  }

  return last;
};

/**
 * Pure: returns the new exclude text. Never touches the filesystem.
 *
 * Each withhold appends two lines — `# <reason>` then the verbatim path at
 * column zero — immediately after the last non-blank line of its category's
 * block, which keeps the blank separator before the next category header.
 * Categories are re-parsed per withhold because each splice shifts the line
 * indices of every category below it.
 */
export const applyWithholds = (
  excludeText: string,
  withholds: readonly WithholdAnswer[]
): string => {
  const lines = excludeText.split('\n');

  for (const withhold of withholds) {
    const category = parseCategoryLines(lines).find(
      (candidate) => candidate.number === withhold.category
    );

    // `validateAnswers` has already rejected an unknown category, so this is
    // unreachable through the CLI; a direct caller gets a no-op rather than a
    // withhold silently filed under the wrong heading.
    if (category !== undefined) {
      const insertAt = findLastNonBlankLine(
        lines,
        category.headerLineIndex,
        findBlockEnd(lines, category)
      );
      lines.splice(
        insertAt + 1,
        0,
        `# ${withhold.reason.trim()}`,
        withhold.path
      );
    }
  }

  return lines.join('\n');
};
