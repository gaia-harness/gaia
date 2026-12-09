/** The evidence bar for a challenger's refute where no person reviews it. */
import {
  citedFileLines,
  findVerdict,
  verdictDetail,
} from './challenge-verdict.js';
import type {FlowContext} from './state.js';

/** The part of a verdict line the record and the PR comment keep. */
export const VERDICT_TEXT_LIMIT = 600;

export const challengerKeywords = [
  'DOWNGRADE',
  'REFUTED',
  'REQUIREMENT-CONFLICT',
  'STANDS',
] as const;

const CITATION_READ_TIMEOUT_SECONDS = 30;

// Whether `file` is a tracked file at HEAD with at least `line` lines. A path
// outside the audited tree (`~/`, another absolute path) cannot be checked, so
// it does not count.
const isCitationResolvable = (
  context: FlowContext,
  {file, line}: {file: string; line: number}
): boolean => {
  const relative =
    file.startsWith(`${context.root}/`) ?
      file.slice(context.root.length + 1)
    : file.replace(/^\.\//, '');

  if (
    relative === '' ||
    relative.startsWith('/') ||
    relative.startsWith('~') ||
    line < 1
  ) {
    return false;
  }

  const shown = context.effects.run(
    'git',
    ['-C', context.root, 'show', `HEAD:${relative}`],
    {timeoutSeconds: CITATION_READ_TIMEOUT_SECONDS}
  );

  return (
    shown.exitCode === 0 &&
    line <= shown.stdout.replace(/\n$/, '').split('\n').length
  );
};

/**
 * `reply` with a refute that cites no `file:line` turned into a STANDS. The
 * citation must name a file at HEAD and a line within it, and sit inside the
 * text the record keeps.
 */
export const requireCitation = (
  context: FlowContext,
  reply: string
): string => {
  const verdict = findVerdict(reply, challengerKeywords);

  if (verdict?.keyword !== 'REFUTED') return reply;

  const kept = verdict.line.slice(0, VERDICT_TEXT_LIMIT);

  if (
    citedFileLines(verdictDetail(verdict.keyword, kept)).some((citation) =>
      isCitationResolvable(context, citation)
    )
  ) {
    return reply;
  }

  return `STANDS: a refute with no file:line citation: ${verdict.line}`;
};
