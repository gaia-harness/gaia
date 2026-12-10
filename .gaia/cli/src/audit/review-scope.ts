/** What a narrow run hands its reviews, and what it carries to the next run. */
import path from 'node:path';
import type {Finding, FlowContext, RecordFinding} from './state.js';
import {git} from './step-helpers.js';

/** A scoped review's two inputs, written into the audit folder. */
export type ReviewScope = {contextFile: string; priorFindingsFile: string};

// git's built-in function-context drivers, so `diff -W` widens a hunk to its
// whole section or function rather than to a blank-line-bounded guess.
const ATTRIBUTES = '*.md diff=markdown\n*.sh diff=bash\n*.bats diff=bash\n';

/**
 * Writes the changed hunks of `paths` between two revisions, each widened to
 * its enclosing function or section, and the earlier findings, for a scoped
 * review; undefined when the diff cannot be read.
 */
export const writeReviewScope = (
  context: FlowContext,
  {
    from,
    label,
    paths,
    priorFindings,
    to,
  }: {
    from: string;
    label: string;
    paths: readonly string[];
    priorFindings: readonly RecordFinding[];
    to: string;
  }
): ReviewScope | undefined => {
  const attributesFile = path.join(context.auditFolder, 'scope-attributes');

  context.effects.writeFile(attributesFile, ATTRIBUTES);

  const diff = git(
    context,
    '-c',
    `core.attributesFile=${attributesFile}`,
    'diff',
    '--no-ext-diff',
    // The repository's own `-diff`, `binary` and textconv attributes would
    // otherwise show the reviewer no code.
    '--text',
    '--no-textconv',
    '--no-color',
    '--no-renames',
    '-W',
    from,
    to,
    '--',
    ...paths.map((file) => `:(literal)${file}`)
  );

  if (diff.exitCode !== 0) return undefined;

  const contextFile = path.join(context.auditFolder, `${label}-context.diff`);
  const priorFindingsFile = path.join(
    context.auditFolder,
    `${label}-prior-findings.json`
  );

  context.effects.writeFile(contextFile, diff.stdout);
  context.effects.writeFile(
    priorFindingsFile,
    `${JSON.stringify(priorFindings, null, 2)}\n`
  );

  return {contextFile, priorFindingsFile};
};

const toRecordFinding = ({
  file,
  line,
  severity,
  summary,
}: Finding): RecordFinding => ({
  file,
  ...(line === undefined ? {} : {line}),
  severity,
  summary,
});

/** The findings a record carries forward: non-security, not fixed or refuted. */
export const standingFindings = (
  findings: readonly Finding[]
): RecordFinding[] =>
  findings
    .filter(
      (finding) =>
        !finding.isSecurity &&
        finding.outcome !== 'fixed' &&
        finding.outcome !== 'refuted'
    )
    .map((finding) => toRecordFinding(finding));

/**
 * The findings a fix review re-checks: all but the refuted ones. A `fixed`
 * outcome is only the fixer's claim, which is what the review is there to test.
 * A security finding keeps its mark, so one reported again stays unpublished.
 */
export const fixReviewFindings = (
  findings: readonly Finding[]
): (RecordFinding & {security?: true})[] =>
  findings
    .filter((finding) => finding.outcome !== 'refuted')
    .map((finding) => ({
      ...toRecordFinding(finding),
      ...(finding.isSecurity ? {security: true as const} : {}),
    }));
