/** The files a branch leaves over a length limit under an exemption comment: counted in the pull request's comment and named at the terminal, so that none is exempted unseen. */
import {createTextAtBase} from '../fitness/base-text.js';
import {isRenameSourceFor} from '../fitness/rules/line-limit.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {
  EXEMPTION_NAME,
  isExemptFrom,
  LENGTH_LIMITS,
} from '../util/length-exemption.js';
import type {AuditSummary} from './comment.js';
import type {FlowContext} from './state.js';
import {git, isMaintainerRepository, showAt} from './step-helpers.js';

/**
 * The files that hold, at `head`, either exemption comment that they did not
 * hold at the merge base, a renamed file read there under its old path, as the
 * line-limit rules read it. The comments are read at `head`, so one an earlier
 * run's fix wrote counts too; renames are found in the working tree.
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

  const textAtBase = createTextAtBase(context.root, context.base);

  return splitZStream(listed.stdout)
    .map((entry) => entry.slice(`${head}:`.length))
    .filter((file) => {
      const text = showAt(context, head, file) ?? '';
      const baseText = textAtBase(file, isRenameSourceFor(file)) ?? '';

      return LENGTH_LIMITS.some(
        (limit) => isExemptFrom(text, limit) && !isExemptFrom(baseText, limit)
      );
    });
};

/** The comment's section on the exempted files; empty when there are none. It names none, since a name can point at a security finding. */
export const exemptedSection = ({
  exemptedFiles: files = [],
}: AuditSummary): string[] =>
  files.length === 0 ?
    []
  : [
      '### Files to split after the merge',
      '',
      `${files.length} ${files.length === 1 ? 'file is' : 'files are'} over a line limit, and exempt from it until split. Each carries its exemption comment in this pull request's diff. The merge files a split issue for each.`,
      '',
    ];

/** The terminal's line that names the exempted files; undefined when there are none. */
export const exemptedLine = ({
  exemptedFiles: files = [],
}: AuditSummary): string | undefined =>
  files.length === 0 ?
    undefined
  : `exempt from the line limit until split, a split issue is filed after the merge: ${files.join(', ')}`;
