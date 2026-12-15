/**
 * The quote check: each requirement the distiller keeps carries `quote`, a
 * span it copied word for word from the trusted source its `source` names, and
 * a requirement whose quote is not in that source's text is dropped. A demand
 * from a context-only issue that the distiller rewords under a trusted label
 * has no such span to quote, so the rewording no longer carries it through.
 */
import path from 'node:path';
import {
  ISSUE_LABEL_PATTERN,
  ISSUE_NUMBER_PATTERN,
  SOURCE_SEPARATOR_PATTERN,
} from './context-only-requirements.js';
import type {CaptureRow, PullRequestContext} from './distiller-input.js';
import type {Requirement} from './state.js';

/** A distilled requirement with the span it quotes from its source. */
export type QuotedRequirement = Requirement & {quote?: string};

/** Why the quote check drops a requirement; never the quote itself. */
export type QuoteDrop = {
  id: string;
  reason: 'no quote' | 'quote not in its source';
};

export type QuoteSources = {
  context: PullRequestContext;
  /** Reads a repository file a `file <path>` label names; undefined when absent. */
  readRepositoryFile: (relativePath: string) => string | undefined;
  rows: readonly CaptureRow[];
};

/**
 * Whitespace runs collapsed to one space, trimmed: a quote that crosses a line
 * break or a wrapped line still matches, and everything else must match exactly.
 */
export const normalize = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

const ROW_LABEL_PATTERN = /^(prompt|answer|message)\b/i;
const FILE_LABEL_PATTERN = /^file (.+)$/i;

const issueText = (issue: PullRequestContext['issues'][number]): string =>
  `${issue.title}\n${issue.body}`;

/**
 * The trusted texts one source label names. A label the distiller prompt does
 * not define names every capture, the PR description and every writer issue:
 * only a run with no context-only issue keeps such a label (context-only
 * requirements drop it otherwise), and there all of those are trusted.
 */
const textsOf = (label: string, sources: QuoteSources): string[] => {
  const {context, readRepositoryFile, rows} = sources;
  const writerIssues = context.issues.filter(
    (issue) => issue.isRequirementSource
  );
  const rowKind = ROW_LABEL_PATTERN.exec(label)?.[1]?.toLowerCase();

  if (rowKind !== undefined) {
    return rows.filter((row) => row.kind === rowKind).map((row) => row.text);
  }
  if (/^pr description$/i.test(label)) return [context.description];

  const file = FILE_LABEL_PATTERN.exec(label)?.[1];

  if (file !== undefined) {
    const text = readRepositoryFile(file.trim());

    return text === undefined ? [] : [text];
  }

  if (ISSUE_LABEL_PATTERN.test(label)) {
    const named = new Set(
      [...label.matchAll(ISSUE_NUMBER_PATTERN)].map(([, number]) =>
        Number(number)
      )
    );

    return writerIssues
      .filter((issue) => named.has(issue.number))
      .map(issueText);
  }

  return [
    ...rows.map((row) => row.text),
    context.description,
    ...writerIssues.map(issueText),
  ];
};

/** Reads `relativePath` under `root`, refusing a path that leaves it. */
export const repositoryFileReader =
  (readFile: (file: string) => string | undefined, root: string) =>
  (relativePath: string): string | undefined => {
    const relative = path.relative(root, path.resolve(root, relativePath));
    const isOutside =
      relative === '' || relative.startsWith('..') || path.isAbsolute(relative);

    return isOutside ? undefined : readFile(path.join(root, relative));
  };

/**
 * Keeps each requirement whose quote appears in the text of a source its
 * `source` names, and reports every other one with its reason.
 */
export const withQuotedSources = (
  requirements: readonly QuotedRequirement[],
  sources: QuoteSources
): {dropped: QuoteDrop[]; kept: QuotedRequirement[]} => {
  const normalizedByLabel = new Map<string, string[]>();

  const normalizedTextsOf = (label: string): string[] => {
    const cached = normalizedByLabel.get(label);

    if (cached !== undefined) return cached;

    const texts = textsOf(label, sources).map(normalize);

    normalizedByLabel.set(label, texts);

    return texts;
  };

  const dropReason = ({
    quote = '',
    source,
  }: QuotedRequirement): QuoteDrop['reason'] | undefined => {
    const normalized = normalize(quote);

    if (!/[\p{L}\p{N}]/u.test(normalized)) return 'no quote';

    const isQuoted = source
      .trim()
      .split(SOURCE_SEPARATOR_PATTERN)
      .some((label) =>
        normalizedTextsOf(label.trim()).some((text) =>
          text.includes(normalized)
        )
      );

    return isQuoted ? undefined : 'quote not in its source';
  };
  const kept: QuotedRequirement[] = [];
  const dropped: QuoteDrop[] = [];

  for (const requirement of requirements) {
    const reason = dropReason(requirement);

    if (reason === undefined) kept.push(requirement);
    else dropped.push({id: requirement.id, reason});
  }

  return {dropped, kept};
};
