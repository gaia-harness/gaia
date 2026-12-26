/** The files a branch leaves over a length limit under an exemption comment, named so that none is exempted unseen. */
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {
  EXEMPTION_NAME,
  isLintExempt,
  isMarkedExempt,
} from '../util/length-exemption.js';
import {codeSpan} from './comment-format.js';
import {publishedSecuritySet} from './comment-withheld.js';
import type {AuditSummary} from './comment.js';
import {comparableFile} from './run-security.js';
import type {FlowContext} from './state.js';
import {git, isMaintainerRepository, showAt} from './step-helpers.js';

/**
 * The files whose exemption comment is at `head` and not at the merge base.
 * Read from the commits, so a comment an earlier run's fix wrote counts too.
 */
export const exemptedFiles = (
  context: Pick<FlowContext, 'base' | 'effects' | 'root'>,
  head: string
): string[] => {
  if (!isMaintainerRepository(context)) return [];

  const listed = git(
    context,
    ...gitZArgs('grep', ['--no-color', '-l', '-F', '-e', EXEMPTION_NAME, head])
  );

  const isExemptAt = (revision: string, file: string): boolean => {
    const text = showAt(context, revision, file) ?? '';

    return isMarkedExempt(text) || isLintExempt(text);
  };

  return splitZStream(listed.stdout)
    .map((entry) => entry.slice(`${head}:`.length))
    .filter(
      (file) => isExemptAt(head, file) && !isExemptAt(context.base, file)
    );
};

/** The exempted files as the comment and the terminal list them: a security finding's file is only counted. */
const exemptedEntries = (
  summary: AuditSummary,
  format: (file: string) => string = (file) => file
): string[] => {
  const files = summary.exemptedFiles ?? [];
  const set = publishedSecuritySet(summary);
  const shown = files.filter(
    (file) => !set.isEveryFile && !set.files.has(comparableFile(file))
  );
  const hidden = files.length - shown.length;

  return [
    ...shown.map(format),
    ...(hidden === 0 ? [] : [`${hidden} more, recorded locally`]),
  ];
};

/** The comment's section on the exempted files; empty when there are none. */
export const exemptedSection = (summary: AuditSummary): string[] => {
  const entries = exemptedEntries(summary, codeSpan);

  if (entries.length === 0) return [];

  return [
    '### Files to split after the merge',
    '',
    'Over the line limit, and exempt from it until they are split. The merge files a split issue for each.',
    '',
    ...entries.map((entry) => `- ${entry}`),
    '',
  ];
};

/** The terminal's line on the exempted files; undefined when there are none. */
export const exemptedLine = (summary: AuditSummary): string | undefined => {
  const entries = exemptedEntries(summary);

  return entries.length === 0 ?
      undefined
    : `exempt from the line limit until split, a split issue is filed after the merge: ${entries.join(', ')}`;
};
