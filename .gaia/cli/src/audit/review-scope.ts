/** What a narrow run hands its reviews, and what it carries to the next run. */
import path from 'node:path';
import type {Finding, FlowContext, RecordFinding} from './state.js';
import {git} from './step-helpers.js';

/** A scoped review's two inputs, written into the audit folder. */
export type ReviewScope = {contextFile: string; priorFindingsFile: string};

// git's built-in function-context drivers, so `diff -W` widens a hunk to its
// whole section or function rather than to a blank-line-bounded guess.
const ATTRIBUTES = '*.md diff=markdown\n*.sh diff=bash\n*.bats diff=bash\n';

// git's well-known empty tree: as the attribute source it holds no
// `.gitattributes`.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * The paths the repository marks `linguist-generated` at `revision`; undefined
 * when git cannot answer.
 */
const generatedPaths = (
  context: FlowContext,
  revision: string,
  paths: readonly string[]
): Set<string> | undefined => {
  // check-attr refuses an empty path list.
  if (paths.length === 0) return new Set();

  const checked = git(
    context,
    'check-attr',
    '-z',
    '--source',
    revision,
    'linguist-generated',
    '--',
    ...paths
  );

  if (checked.exitCode !== 0) return undefined;

  // `-z` prints a path, attribute, value triple per path.
  const fields = checked.stdout.split('\0');

  return new Set(
    fields.filter(
      (_, index) =>
        index % 3 === 0 && ['set', 'true'].includes(fields[index + 2] ?? '')
    )
  );
};

/**
 * Writes the changed hunks of `paths` between two revisions, each widened to
 * its enclosing function or section, and the earlier findings, for a scoped
 * review; files the merge base marks generated are listed by name only.
 * Undefined when git cannot read the diff or the merge base's attributes, or
 * reads a shown file as binary.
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

  // The merge base's attributes, never the reviewed revision's: a branch that
  // marks its own file generated would otherwise hide its content.
  const generated = generatedPaths(context, context.base, paths);

  if (generated === undefined) return undefined;

  const shown = paths.filter((file) => !generated.has(file));
  // With no path, git would diff the whole range.
  const diff =
    shown.length === 0 ?
      undefined
    : git(
        context,
        // The repository's own in-tree `-diff`, `binary` and `diff=<driver>`
        // attributes would otherwise hide text files.
        `--attr-source=${EMPTY_TREE}`,
        '-c',
        `core.attributesFile=${attributesFile}`,
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--no-renames',
        '-W',
        from,
        to,
        '--',
        ...shown.map((file) => `:(literal)${file}`)
      );

  if (diff !== undefined && diff.exitCode !== 0) return undefined;

  // git's binary check (a NUL byte, UTF-16, or a `-diff` in
  // `$GIT_DIR/info/attributes`, which `--attr-source` does not replace) would
  // hide a text file's content, so a shown file git calls binary makes the
  // scope unreadable and the review falls back to its unscoped range.
  if (
    diff?.stdout.split('\n').some((line) => line.startsWith('Binary files '))
  ) {
    return undefined;
  }

  // A name is quoted, since git allows a newline in one.
  const generatedList = [...generated]
    .map(
      (file) =>
        `# Generated files changed (content not shown): ${JSON.stringify(file)}\n`
    )
    .join('');

  const contextFile = path.join(context.auditFolder, `${label}-context.diff`);
  const priorFindingsFile = path.join(
    context.auditFolder,
    `${label}-prior-findings.json`
  );

  context.effects.writeFile(
    contextFile,
    `${diff?.stdout ?? ''}${generatedList}`
  );
  context.effects.writeFile(
    priorFindingsFile,
    `${JSON.stringify(priorFindings, null, 2)}\n`
  );

  return {contextFile, priorFindingsFile};
};

/** Marks as security, by file alone, every finding in one of `securityFiles`. */
export const markSecurityByFile = (
  findings: Finding[],
  securityFiles: ReadonlySet<string>
): Finding[] => {
  for (const finding of findings) {
    if (!finding.isSecurity && securityFiles.has(finding.file)) {
      finding.isSecurity = true;
      finding.isSecurityByFile = true;
    }
  }

  return findings;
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

/**
 * Whether the next run may re-check a finding: never a security finding the
 * reviewer named as one. One marked by its file alone is carried, unpublished.
 */
export const isCarried = (finding: Finding): boolean =>
  !finding.isSecurity || finding.isSecurityByFile === true;

const toCarriedFinding = (finding: Finding): RecordFinding => ({
  ...toRecordFinding(finding),
  ...(finding.isSecurityByFile === true ? {unpublished: true as const} : {}),
});

/** The findings still standing: carried, not fixed or refuted. */
export const standingFindings = (
  findings: readonly Finding[]
): RecordFinding[] =>
  findings
    .filter(
      (finding) =>
        isCarried(finding) &&
        finding.outcome !== 'fixed' &&
        finding.outcome !== 'refuted'
    )
    .map((finding) => toCarriedFinding(finding));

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
      ...toCarriedFinding(finding),
      ...(finding.isSecurity && finding.isSecurityByFile !== true ?
        {security: true as const}
      : {}),
    }));
