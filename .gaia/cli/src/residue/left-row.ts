/**
 * One finding as a row of the audit summary's lists: a severity dot and word,
 * the finding's first sentence as a link to its line at the audited head, a
 * line of labels, then the rest of the problem, the requirement it breaks, the
 * impact, the suggested fix and the location, folded. `lookRowFailureMode` reads
 * it back for the residue reader, so the writer and the reader sit together.
 */
import {
  asSentenceEnd,
  codeSpan,
  defuseMarkup,
  firstSentence,
} from '../audit/comment-format.js';
import {PR_BODY_FILE} from '../audit/state.js';
import {shortened} from './shortened.js';

/** Closes every fold a row opens. */
export const FOLDED_DETAIL_CLOSE = '</details>';

/** The fold a row puts its details in. */
const ROW_FOLD_OPEN = '<details><summary>Impact and suggested fix</summary>';

/** Opens a prose-check finding's summary, so a person's own prose pass finds it; the criterion and the quoted text follow. */
export const PROSE_CHECK_PREFIX = 'prose check';

/** A pattern for how a prose finding's summary opens, up to its criterion. An older driver's prefix is read too, since its records still hold it. */
export const PROSE_CHECK_OPENING = String.raw`(?:${PROSE_CHECK_PREFIX}|prose on a driver hunk) \(`;

/** The dot before each severity word; the word always follows, so no meaning rests on color. */
const SEVERITY_DOTS = {
  Critical: '🚨',
  Major: '🔴',
  Minor: '🔵',
} as const;

/** One row as given to `leftRowLines`. */
export type LeftRow = {
  file: string;
  impact?: string;
  /** Shows the location alone of the details, to make the body fit. */
  isBare?: boolean;
  /** The row's `gaia-debt-key` fields; a row with none is not triaged. */
  key?: string;
  label?: RowLabel;
  /** The cited lines, first linked; empty or 0 when the finding names none. */
  lines: readonly number[];
  /** A note after the reason tag: who refuted it, what an accept said, that it was not double-checked. */
  note?: string;
  /** The number an `audit-accept` line takes for this finding. */
  number?: number;
  question?: string;
  /** The commit the first line counts in; unknown, the title never links. */
  raisedAt?: string;
  /** The stated requirement it breaks, quoted. */
  requirement?: string;
  severity?: string;
  summary: string;
  /** Why the finding is still in the code; none when its list gives no reason or it is on the pull request's description. */
  tag?: string;
  /** The test a test-value row is about, whose line comment words it otherwise. */
  testName?: string;
};

/** Whether a rerun shows the row's finding in the earlier run too. */
export type RowLabel = 'Carried' | 'New';

/** How much of the rows' details a body over GitHub's size limit lacks, each step adding to the one before it: those of the fixed findings, those of the refuted ones, and the length of the others. */
export const DETAIL_CUTS = ['none', 'fixed', 'declined', 'left'] as const;

export type DetailCut = (typeof DETAIL_CUTS)[number];

/** Whether the body lacks the details `cut` names. */
export const isDetailCut = (
  links: RowLinks | undefined,
  cut: DetailCut
): boolean =>
  DETAIL_CUTS.indexOf(links?.cut ?? 'none') >= DETAIL_CUTS.indexOf(cut);

// The characters a row shows of each detail once `left` is cut, about.
const CUT_CHARACTERS = 160;

/** Where a row links: its title into the audited head in the repository's web address, and its line comment. */
export type RowLinks = {
  /** The address of the finding's line comment on the pull request, when it has one. */
  commentUrl?: (
    row: Pick<LeftRow, 'file' | 'lines' | 'summary' | 'testName'>
  ) => string | undefined;
  /** What the rows leave out; absent, nothing. */
  cut?: DetailCut;
  head: string;
  /** The file at the head a cited value names; undefined when a line of it counted in `raisedAt` cannot link there. */
  linkedFile: (
    cited: string,
    raisedAt: string | undefined
  ) => string | undefined;
  repositoryUrl: string;
};

type Severity = keyof typeof SEVERITY_DOTS;

// A summary is one line: a newline would end the list item and drop the rest
// of the entry out of the unit the reader collects.
export const oneLine = (text: string): string =>
  defuseMarkup(text.replaceAll(/\s+/g, ' ')).trim();

const LOOK_FIELD_LABELS = [
  'Rest of the problem',
  'Requirement',
  'Impact',
  'Suggested fix',
] as const;

// The label each field opens with, which ends the one before it.
const LOOK_FIELD_SPLIT = new RegExp(
  String.raw`\*\*(${LOOK_FIELD_LABELS.join('|')}):\*\*`
);

// Model-written text of a row: a field label it quotes is respelled, since the
// reader would end a field there.
const rowText = (text: string): string =>
  oneLine(text).replaceAll(new RegExp(LOOK_FIELD_SPLIT, 'g'), '**$1**:');

// The text a prose-check summary quotes, which may hold quotes of its own.
export const PROSE_CHECK_QUOTE = new RegExp(
  String.raw`(?<=^${PROSE_CHECK_OPENING}[^)]*\): ").*?(?="(?: Fix: |$))`
);

// A double quote opens a quoted span only when no letter or digit precedes it
// and text follows it, and closes one only the other way round, or between two
// spaces. So an inch mark (`5"`), a bare mark or a bracketed one (`("). `) opens
// none. A span of a few punctuation marks or spaces (`". "`) needs no text.
const QUOTED_SPAN =
  /(?<![\p{L}\p{N}])"([^"\p{L}\p{N}]{1,3}|(?![\s)\]},;:!?]|\.(?:\s|$))[^"]*(?:(?<![\s([{])|(?<=\s)(?="(?:\s|$))))"(?![\p{L}\p{N}])/gu;

// The first sentence of `problem`, kept whole across a double-quoted span unless
// the span holds a sentence end and finishes on a digit (`"Done. Step 2"`), where
// the closing quote may be an inch mark. A quote inside a code span, or alone
// between single quotes or slashes (`'"'`, `/"/`), opens none.
const leadOf = (problem: string): string =>
  problem.slice(
    0,
    firstSentence(
      // The quote marks stay: one opens a sentence.
      problem
        .replace(PROSE_CHECK_QUOTE, (quoted) => '_'.repeat(quoted.length))
        .replaceAll(/`[^`]*`/g, (code) => code.replaceAll('"', '_'))
        .replaceAll(/(?<=(['/]))"(?=\1)/g, '_')
        .replaceAll(QUOTED_SPAN, (span, quoted: string) =>
          /\p{N}$/u.test(quoted) && /[.!?]\s/.test(quoted) ?
            span
          : `"${'_'.repeat(quoted.length)}"`
        )
    ).length
  );

/** The short sentence that states `problem`: a row's title, and its line comment. */
export const shortProblem = (problem: string): string => {
  const lead = leadOf(problem);

  return lead === '' ? problem : asSentenceEnd(lead);
};

/** What a row shows for an impact or fix its summary did not give. */
const NOT_GIVEN_BY_REVIEW = 'not given by the review';

/** What a row shows in place of a location when the finding names no line. */
const NO_LINE = 'No line to link to.';

/** What follows the file's code span when the finding names a file but no line. */
const FILE_WITHOUT_LINE = ` · ${NO_LINE}`;

// A review ends its summary with a `Fix:` sentence. One that follows a sentence
// end or a closing mark opens it; the last of those wins, since the text before
// it may quote an earlier fix. With none, the last bare `Fix:` is taken, which
// cuts a summary that only mentions one in mid-sentence: nothing is lost, but
// the rest of the sentence shows as the fix.
const BEFORE_FIX_MARK = String.raw`[!"'.?\])\x60…”’]`;
const FIX_SENTENCE = new RegExp(
  String.raw`(?:^|(?<=${BEFORE_FIX_MARK})\s)Fix:\s+`,
  'gu'
);

/** Matches text ending in a mark that lets a `Fix:` sentence follow it. */
export const ENDS_BEFORE_FIX = new RegExp(`${BEFORE_FIX_MARK}$`, 'u');
const BARE_FIX = /\sFix:\s+/g;

export const onOneLine = (summary: string): string =>
  summary.replaceAll(/\s+/g, ' ').trim();

// A code span: a run of backticks, closed by the next run of the same length.
const CODE_SPAN = String.raw`(?<!\x60)(\x60+)(?!\x60).+?(?<!\x60)\1(?!\x60)`;

/** `summary` on one line, split at its trailing `Fix:` sentence. */
export const splitFix = (
  summary: string
): {fix: string | undefined; problem: string} => {
  const flat = onOneLine(summary);
  const last =
    [...flat.matchAll(FIX_SENTENCE)].pop() ??
    [...flat.matchAll(BARE_FIX)].pop();

  if (last === undefined) return {fix: undefined, problem: flat};

  return {
    fix: flat.slice(last.index + last[0].length).trim() || undefined,
    // A summary that is only a `Fix:` sentence still owes the row a sentence.
    problem: flat.slice(0, last.index).trim() || flat,
  };
};

/** `severity` as a row shows it: anything but Critical or Major reads as Minor. */
export const severityOf = (severity: string | undefined): Severity =>
  severity === 'Critical' || severity === 'Major' ? severity : 'Minor';

// Every title is written this way, linked or not, so a plain one that opens
// with a bracket does not read as a link. Link text ends at the first unescaped
// `]`, so brackets and the escape character itself are escaped. A code span
// shows a backslash and hides its own brackets, so it stays as written; a
// backtick that opens no span is escaped, or a later one on the line would
// close it across the link.
const linkText = (text: string): string =>
  text.replaceAll(
    new RegExp(String.raw`${CODE_SPAN}|[[\\\]\x60]`, 'g'),
    (part, fence?: string) => (fence === undefined ? `\\${part}` : part)
  );

// What `linkText` writes: a code span, or an escaped character. The last
// alternative is the `](` that ends the text.
const LINK_TEXT_PART = new RegExp(
  String.raw`${CODE_SPAN}|\\([[\\\]\x60])|\]\(`,
  'g'
);

// Each path segment percent-encoded, parentheses too, since a bare `)` would
// end the link's destination.
const encodedPath = (file: string): string =>
  file
    .split('/')
    .map((segment) =>
      encodeURIComponent(segment).replaceAll('(', '%28').replaceAll(')', '%29')
    )
    .join('/');

// GitHub renders a Markdown file and ignores the line anchor unless the link
// asks for the plain text.
const MARKDOWN_FILE = /\.(?:markdown|md|mdx)$/i;

// Nothing in the repository to link to: the pull request's description, an
// absolute path, and the folders Git never tracks.
const isUntracked = (file: string): boolean =>
  file === PR_BODY_FILE || /^(?:\/|\.notebook\/|\.gaia\/local\/)/.test(file);

/** The address of a row's line in the audited head; undefined with no line, no tracked file, or a line the head may not hold. */
const lineLink = (
  links: RowLinks | undefined,
  {file, lines: [line], raisedAt}: LeftRow
): string | undefined => {
  if (
    links === undefined ||
    file === '' ||
    file === '-' ||
    isUntracked(file) ||
    line === undefined ||
    line < 1
  ) {
    return undefined;
  }

  const linked = links.linkedFile(file, raisedAt);

  return linked === undefined ? undefined : (
      `${links.repositoryUrl}/blob/${links.head}/${encodedPath(linked)}${MARKDOWN_FILE.test(linked) ? '?plain=1' : ''}#L${line}`
    );
};

/** The dot and bold severity word every row opens with. */
export const rowSeverity = (severity: string | undefined): string => {
  const word = severityOf(severity);

  return `${SEVERITY_DOTS[word]} **${word}**`;
};

const hasLine = (row: LeftRow): boolean =>
  row.file !== '' && row.file !== '-' && (row.lines[0] ?? 0) > 0;

/**
 * A row: the dot and severity word, the finding's first sentence linked to its
 * line, then the number, label, reason tag, note, link to its line comment and
 * question when given, and the key. Below it, folded, the rest of the problem,
 * the requirement it breaks, the impact, the suggested fix and the location.
 * With no impact given, the rest of the problem stands in for it.
 */
export const leftRowLines = (given: LeftRow, links?: RowLinks): string[] => {
  // An accept recorded with no line adds a 0 beside another accept's real one.
  const row = {...given, lines: given.lines.filter((line) => line > 0)};
  const {fix, problem} = splitFix(row.summary);
  const lead = leadOf(problem);
  const title = rowText(shortProblem(problem));
  const isShort = isDetailCut(links, 'left');
  const detailText = (text: string): string =>
    isShort ? shortened(rowText(text), CUT_CHARACTERS) : rowText(text);
  const rest = detailText(problem.slice(lead.length));
  const givenImpact = detailText(row.impact ?? '');
  const impact = givenImpact || rest || NOT_GIVEN_BY_REVIEW;
  const severity = severityOf(row.severity);
  const link = lineLink(links, row);
  const comment = links?.commentUrl?.(row);
  const labels = [
    row.number === undefined ? '' : `Finding ${row.number}`,
    row.label ?? '',
    row.tag ?? '',
    row.note === undefined ? '' : rowText(row.note),
    comment === undefined ? '' : `[Line comment](${comment})`,
    // Last, since it may hold the separator and is read to the line's end.
    row.question === undefined ?
      ''
    : `Unsettled: ${asSentenceEnd(rowText(row.question))}`,
  ].filter((label) => label !== '');
  const key =
    row.key === undefined ? '' : ` <!-- gaia-debt-key: v1 ${row.key} -->`;
  const hasFile = row.file !== '' && row.file !== '-';
  const location =
    hasLine(row) ? codeSpan(oneLine(`${row.file}:${row.lines.join(', ')}`))
    : hasFile ? `${codeSpan(oneLine(row.file))}${FILE_WITHOUT_LINE}`
    : NO_LINE;
  const detail = [
    ...(givenImpact === '' || rest === '' ?
      []
    : [`  **Rest of the problem:** ${rest}`, '']),
    ...(row.requirement === undefined ?
      []
    : [`  **Requirement:** "${detailText(row.requirement)}"`, '']),
    `  **Impact:** ${impact}`,
    '',
    `  **Suggested fix:** ${fix === undefined ? NOT_GIVEN_BY_REVIEW : detailText(fix)}`,
    '',
    `  ${location}`,
  ];
  const shownTitle =
    link === undefined ? linkText(title) : `[${linkText(title)}](${link})`;
  const labelLine = labels.length === 0 ? '' : `<br>${labels.join(' · ')}`;
  const head = `- ${rowSeverity(severity)} · ${shownTitle}${labelLine}${key}`;

  if (row.isBare === true) return [head, '', `  ${location}`, ''];

  return [
    head,
    `  ${ROW_FOLD_OPEN}`,
    '',
    ...detail,
    '',
    `  ${FOLDED_DETAIL_CLOSE}`,
  ];
};

// The location that closes a row's detail, cut off its last field: the code
// span, its fence however long, or the words a row with no line shows.
const withoutLocation = (field: string): string => {
  const trimmed = field.trim();
  // Only the file's code span stands before ` · No line to link to.`; with
  // the words alone, a code span ending the fix is the fix's own.
  const isFileWithoutLine = trimmed.endsWith(FILE_WITHOUT_LINE);

  if (!isFileWithoutLine && trimmed.endsWith(NO_LINE)) {
    return trimmed.slice(0, -NO_LINE.length).trim();
  }

  const text =
    isFileWithoutLine ?
      trimmed.slice(0, -FILE_WITHOUT_LINE.length).trim()
    : trimmed;

  if (!text.endsWith('`')) return text;

  let fenceLength = 0;

  while (text.at(-1 - fenceLength) === '`') fenceLength += 1;

  const fence = '`'.repeat(fenceLength);
  const open = text.lastIndexOf(fence, text.length - fence.length - 1);

  return open === -1 ? text : text.slice(0, open).trim();
};

// The title as it was before `linkText`.
const withoutEscapes = (text: string): string =>
  text.replaceAll(
    LINK_TEXT_PART,
    (part, _fence?: string, escaped?: string) => escaped ?? part
  );

// The title and what follows it. A linked title's text ends at the first `](`
// outside a code span whose `]` no backslash escapes; its destination is a web
// address with no space or `)`. The link closes before the row's labels: the
// scrub can open a plain title with a bare `[`, and a later field can hold a
// link.
const lookTitle = (rest: string): {after: string; title: string} => {
  const end = [rest.indexOf('<br>'), rest.search(LOOK_FIELD_SPLIT)]
    .filter((index) => index !== -1)
    .reduce((first, index) => Math.min(first, index), rest.length);
  const close =
    rest.startsWith('[') ?
      [...rest.slice(0, end).matchAll(LINK_TEXT_PART)].find(
        ({0: part, index}) =>
          part === '](' && /^https?:/.test(rest.slice(index + part.length))
      )
    : undefined;

  if (close === undefined) {
    return {
      after: rest.slice(end),
      title: withoutEscapes(rest.slice(0, end)).trim(),
    };
  }

  const linkEnd = rest.indexOf(')', close.index);

  return {
    after: linkEnd === -1 ? '' : rest.slice(linkEnd + 1),
    title: withoutEscapes(rest.slice(1, close.index)),
  };
};

/**
 * A current-look row's failure mode from its flattened text (bullet and HTML
 * comments gone, whitespace collapsed): its title, any unsettled question,
 * then each folded field, each ending a sentence. Undefined for a
 * row in an older shape, which opens with no severity dot.
 */
export const lookRowFailureMode = (flat: string): string | undefined => {
  const opening = Object.entries(SEVERITY_DOTS)
    .map(([word, dot]) => `${dot} **${word}** · `)
    .find((prefix) => flat.startsWith(prefix));

  if (opening === undefined) return undefined;

  const {after, title} = lookTitle(
    flat
      .slice(opening.length)
      .replace(ROW_FOLD_OPEN, ' ')
      .replace(FOLDED_DETAIL_CLOSE, ' ')
      .trim()
  );
  const [labels = '', ...parts] = after.split(LOOK_FIELD_SPLIT);
  const question = /(?:<br>| · )(Unsettled: .*)$/.exec(labels.trim())?.[1];
  const fields = LOOK_FIELD_LABELS.flatMap((label) => {
    const index = parts.indexOf(label);
    const value = index === -1 ? undefined : parts[index + 1];

    if (value === undefined) return [];

    // Only the last field is followed by the location: an earlier one that ends
    // in a code span ends in its own.
    const text =
      index + 2 === parts.length ? withoutLocation(value) : value.trim();

    return [asSentenceEnd(`${label}: ${text}`)];
  });

  return [
    asSentenceEnd(title),
    ...(question === undefined ? [] : [asSentenceEnd(question)]),
    ...fields,
  ].join(' ');
};

/** `summary` on one line without its trailing `Fix:` sentence: the problem a row shows. */
export const problemText = (summary: string): string =>
  splitFix(summary).problem;
