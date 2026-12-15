import type {CaptureRow, PullRequestContext} from './distiller-input.js';
import type {Requirement} from './state.js';

const ISSUE_NUMBER_PATTERN = /#(\d+)/g;
// A source is one or more of the distiller prompt's labels, joined. A
// separator splits only before another label, so a `file` path that holds a
// comma or " and " stays one label.
const SOURCE_SEPARATOR_PATTERN =
  /(?:[,;]|\band\b)(?=\s*(?:prompt|answer|message|pr description|file|issue)\b)/i;
// A `file` label that also names an issue would carry it past the issue check.
const PLAIN_SOURCE_PATTERN =
  /^(?:prompt|answer|message|pr description|file (?!.*(?:#|\bissues?\s*)\d).+)$/i;
// Shorter words are too common to tie a requirement to an issue's text.
const MINIMUM_WORD_LENGTH = 4;
const ISSUE_SOURCE_PATTERN = /^issue #(\d+)$/i;

/** Lower-cased words only, space-padded so a match starts and ends on a word. */
const toWords = (text: string): string =>
  ` ${text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;

const wordsOf = (padded: string): string[] =>
  padded.split(' ').filter((word) => word.length >= MINIMUM_WORD_LENGTH);

/**
 * Keeps a requirement only when every issue its source names is a closing one
 * by a writer. With a context-only issue among the closing ones, it also drops
 * a source outside the prompt's labels and text found word for word in a
 * context-only issue and in no trusted source, or made mostly of words of four
 * or more letters that only a context-only issue uses (a reworded demand): the
 * issue's text can tell the distiller which label to write. A paraphrase that
 * keeps its trusted words, or borrows only a few of the issue's, still passes.
 * Without a context-only issue there is no untrusted text, so a loosely worded
 * label keeps its requirement.
 */
export const withoutContextOnlySources = (
  requirements: readonly Requirement[],
  context: PullRequestContext,
  rows: readonly CaptureRow[]
): Requirement[] => {
  const writerIssues = context.issues.filter(
    (issue) => issue.isRequirementSource
  );
  const sourceIssues = new Set(writerIssues.map((issue) => issue.number));
  const namesOnlyWriterIssues = (source: string): boolean =>
    [...source.matchAll(ISSUE_NUMBER_PATTERN)].every(([, issueNumber]) =>
      sourceIssues.has(Number(issueNumber))
    );
  const issueWords = (issue: PullRequestContext['issues'][number]): string =>
    toWords(`${issue.title}\n${issue.body}`);
  const contextOnly = context.issues
    .filter((issue) => !issue.isRequirementSource)
    .map(issueWords);

  if (contextOnly.length === 0) {
    return requirements.filter(({source}) => namesOnlyWriterIssues(source));
  }

  const trusted = [
    ...rows.map((row) => toWords(row.text)),
    toWords(context.description),
    ...writerIssues.map(issueWords),
  ];

  const isTrustedLabel = (label: string): boolean => {
    const issue = ISSUE_SOURCE_PATTERN.exec(label);

    return issue === null ?
        PLAIN_SOURCE_PATTERN.test(label)
      : sourceIssues.has(Number(issue[1]));
  };

  const trustedWords = new Set(trusted.flatMap(wordsOf));
  const contextWords = new Set(contextOnly.flatMap(wordsOf));

  // A reworded copy is mostly context-only vocabulary; a writer's demand the
  // distiller phrased with a few common words the issue also uses is not.
  const isMostlyContextWords = (words: string): boolean => {
    const distinctive = wordsOf(words);
    const contextHits = distinctive.filter(
      (word) => contextWords.has(word) && !trustedWords.has(word)
    );

    return contextHits.length * 2 > distinctive.length;
  };

  const isCopiedFromContext = (text: string): boolean => {
    const words = toWords(text);

    return (
      words.trim() !== '' &&
      ((contextOnly.some((issue) => issue.includes(words)) &&
        !trusted.some((source) => source.includes(words))) ||
        isMostlyContextWords(words))
    );
  };

  return requirements.filter(
    ({source, text}) =>
      source
        .trim()
        .split(SOURCE_SEPARATOR_PATTERN)
        .every((label) => isTrustedLabel(label.trim())) &&
      !isCopiedFromContext(text)
  );
};
