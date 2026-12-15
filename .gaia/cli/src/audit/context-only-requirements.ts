import type {CaptureRow, PullRequestContext} from './distiller-input.js';
import type {Requirement} from './state.js';

// A source is one or more of the distiller prompt's labels, joined.
const SOURCE_SEPARATOR_PATTERN = /[,;]| and /i;
// A `file` label that also names an issue would carry it past the issue check.
const PLAIN_SOURCE_PATTERN =
  /^(?:prompt|answer|message|pr description|file (?!.*(?:#|\bissues?\s*)\d).+)$/i;
const ISSUE_SOURCE_PATTERN = /^issue #(\d+)$/i;

/** Lower-cased words only, space-padded so a match starts and ends on a word. */
const toWords = (text: string): string =>
  ` ${text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;

/**
 * Drops what a context-only issue may have put in the list: a source outside
 * the prompt's labels, an issue that is not a closing one by a writer, or text
 * found word for word in a context-only issue and in no trusted source. The
 * last check is there because the issue's text can tell the distiller which
 * label to write. A paraphrase under a trusted label still passes it.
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
  const issueWords = (issue: PullRequestContext['issues'][number]): string =>
    toWords(`${issue.title}\n${issue.body}`);
  const contextOnly = context.issues
    .filter((issue) => !issue.isRequirementSource)
    .map(issueWords);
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

  const isCopiedFromContext = (text: string): boolean => {
    const words = toWords(text);

    return (
      words.trim() !== '' &&
      contextOnly.some((issue) => issue.includes(words)) &&
      !trusted.some((source) => source.includes(words))
    );
  };

  return requirements.filter(
    ({source, text}) =>
      source
        .split(SOURCE_SEPARATOR_PATTERN)
        .every((label) => isTrustedLabel(label.trim())) &&
      !isCopiedFromContext(text)
  );
};
