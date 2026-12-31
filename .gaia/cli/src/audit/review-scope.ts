/** What a scoped review reads, and the findings a run leaves for the next. */
import path from 'node:path';
import {isFixerNote, unsettledQuestion} from './finding-notes.js';
import {ownFixRecordFields} from './record.js';
import type {RecordFinding} from './record.js';
import {isAdmittedClaim} from './requirement-claim.js';
import type {Finding, FlowContext} from './state.js';
import {isSettledByCheck, isWeakTest, logEvent} from './state.js';
import {git} from './step-helpers.js';

export type ReviewScope = FullFilesScope | WrittenScope;

/** A scoped review's two inputs, written into the audit folder. */
export type WrittenScope = {
  contextFile: string;
  /** Files the review also reads from first line to last. */
  fullFiles?: readonly string[];
  /** No file holds the enclosing functions, so the reviewer reads them. */
  isContextMissing?: boolean;
  /** The review reads its whole range: only the re-check applies. */
  isWholeRange?: boolean;
  priorFindingsFile: string;
};

/** A review of its whole range, handed no findings, with files to read in full. */
type FullFilesScope = {
  contextFile?: undefined;
  fullFiles: readonly string[];
  isContextMissing?: undefined;
  isWholeRange?: undefined;
  priorFindingsFile?: undefined;
};

// git's built-in function-context drivers, so `diff -W` widens a hunk to its
// whole section or function rather than to a blank-line-bounded guess.
export const SCOPE_ATTRIBUTES =
  '*.md diff=markdown\n*.sh diff=bash\n*.bats diff=bash\n';

// git's well-known empty tree: as the attribute source it holds no
// `.gitattributes`.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * The git arguments of a scoped review's diff: each changed hunk of `paths`
 * between `from` and `to`, widened to its enclosing function or section.
 */
export const scopeDiffArguments = ({
  attributesFile,
  from,
  paths,
  to,
}: {
  attributesFile: string;
  from: string;
  paths: readonly string[];
  to: string;
}): string[] => [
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
  ...paths.map((file) => `:(literal)${file}`),
];

/** Whether a scoped review's diff shows a file git reads as binary. */
export const showsBinary = (diff: string): boolean =>
  diff.split('\n').some((line) => line.startsWith('Binary files '));

// git's exit status for an option it does not know.
const UNKNOWN_OPTION_EXIT = 129;

// `check-attr --source` and `--attr-source` are newer than some installed
// gits, where every narrow scope fails; the log names why.
const logOldGit = (context: FlowContext, exitCode: number): void => {
  if (exitCode !== UNKNOWN_OPTION_EXIT) return;

  logEvent(context, {
    kind: 'scope-git-too-old',
    reason:
      'this git rejects the attribute-source options a narrowed review needs; upgrade to git 2.41 or newer',
  });
};

/** The git arguments that ask which of `paths` are generated at `revision`. */
export const generatedAttributeArguments = (
  revision: string,
  paths: readonly string[]
): string[] => [
  'check-attr',
  '-z',
  '--source',
  revision,
  'linguist-generated',
  '--',
  ...paths,
];

/** The paths a `generatedAttributeArguments` answer marks generated. */
export const parseGeneratedPaths = (stdout: string): Set<string> => {
  // `-z` prints a path, attribute, value triple per path.
  const fields = stdout.split('\0');

  return new Set(
    fields.filter(
      (_, index) =>
        index % 3 === 0 && ['set', 'true'].includes(fields[index + 2] ?? '')
    )
  );
};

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

  const checked = git(context, ...generatedAttributeArguments(revision, paths));

  if (checked.exitCode !== 0) {
    logOldGit(context, checked.exitCode);

    return undefined;
  }

  return parseGeneratedPaths(checked.stdout);
};

const writeScopeFiles = (
  context: FlowContext,
  {
    content,
    label,
    priorFindings,
  }: {
    content: string;
    label: string;
    priorFindings: readonly PriorFinding[];
  }
): WrittenScope => {
  const contextFile = path.join(context.auditFolder, `${label}-context.diff`);
  const priorFindingsFile = path.join(
    context.auditFolder,
    `${label}-prior-findings.json`
  );

  context.effects.writeFile(contextFile, content);
  // What is left out here is the driver's own, kept in the record for a later
  // run: a reviewer is handed the findings without it.
  context.effects.writeFile(
    priorFindingsFile,
    `${JSON.stringify(
      priorFindings.map(
        ({
          category: _category,
          failure_scenario: _failureScenario,
          fix_break: _fixBreak,
          notes: _notes,
          question: _question,
          raised_at: _raisedAt,
          recorded_tag: _recordedTag,
          unsettled: _unsettled,
          ...finding
        }) => finding
      ),
      null,
      2
    )}\n`
  );

  return {contextFile, priorFindingsFile};
};

/**
 * Writes the changed hunks of `paths` between two revisions, each widened to
 * its enclosing function or section, and the earlier findings, for a scoped
 * review; `also` adds the hunks of its own paths from its own revision, and
 * `incoming` those of its paths between `from` and its own `to`. Files
 * the merge base marks generated are listed by name only. Undefined when git
 * cannot read a diff or the merge base's attributes, or reads a shown file as
 * binary.
 */
export const writeReviewScope = (
  context: FlowContext,
  {
    also = {from: '', paths: []},
    from,
    incoming = {paths: [], to: ''},
    label,
    paths,
    priorFindings,
    to,
  }: {
    also?: {from: string; paths: readonly string[]};
    from: string;
    incoming?: {paths: readonly string[]; to: string};
    label: string;
    paths: readonly string[];
    priorFindings: readonly PriorFinding[];
    to: string;
  }
): undefined | WrittenScope => {
  const attributesFile = path.join(context.auditFolder, 'scope-attributes');

  context.effects.writeFile(attributesFile, SCOPE_ATTRIBUTES);

  // The merge base's attributes, never the reviewed revision's: a branch that
  // marks its own file generated would otherwise hide its content.
  const all = [...new Set([...paths, ...also.paths, ...incoming.paths])];
  const generated = generatedPaths(context, context.base, all);

  if (generated === undefined) return undefined;

  const spans = [
    {from, paths, to},
    {...incoming, from},
    {...also, to},
  ];
  const diffs = spans.flatMap((span) => {
    const shown = span.paths.filter((file) => !generated.has(file));
    const options = {...span, attributesFile, paths: shown};

    // With no path, git would diff the whole range.
    return shown.length === 0 ?
        []
      : [git(context, ...scopeDiffArguments(options))];
  });
  const failed = diffs.find(({exitCode}) => exitCode !== 0);

  if (failed !== undefined) {
    logOldGit(context, failed.exitCode);

    return undefined;
  }

  // git's binary check (a NUL byte, UTF-16, or a `-diff` in
  // `$GIT_DIR/info/attributes`, which `--attr-source` does not replace) would
  // hide a text file's content, so a shown file git calls binary makes the
  // scope unreadable and the caller falls back to a wider review.
  if (diffs.some(({stdout}) => showsBinary(stdout))) return undefined;

  // A name is quoted, since git allows a newline in one.
  const generatedList = [...generated]
    .map(
      (file) =>
        `# Generated files changed (content not shown): ${JSON.stringify(file)}\n`
    )
    .join('');

  return writeScopeFiles(context, {
    content: `${diffs.map(({stdout}) => stdout).join('')}${generatedList}`,
    label,
    priorFindings,
  });
};

/**
 * The scope for a review whose changes could not be narrowed: the reviewer
 * reads its whole range and still re-checks the earlier findings.
 */
export const writeWholeRangeScope = (
  context: FlowContext,
  {
    label,
    priorFindings,
  }: {label: string; priorFindings: readonly PriorFinding[]}
): WrittenScope => ({
  ...writeScopeFiles(context, {
    content:
      '# The changes could not be narrowed, so this file limits nothing: review every change in the range this review names.\n',
    label,
    priorFindings,
  }),
  isWholeRange: true,
});

const toRecordFinding = (held: Finding): RecordFinding => {
  const {
    category,
    challenger,
    deferral,
    failureScenario,
    file,
    id,
    isCarriedChallenged,
    isChallenged,
    isSibling,
    line,
    notes,
    outcome,
    question,
    raisedAt,
    requirement,
    severity,
    source,
    summary,
    unsettled,
  } = held;
  const fixerNotes = notes.filter(isFixerNote);
  // Once carried, a dispute a later reopening replaced reads the same as one
  // still unsettled, so the record says which it is. Only a `recorded`
  // finding gets the line.
  const recordedLine =
    question === undefined && outcome === 'recorded' ?
      unsettledQuestion({challenger, notes, unsettled})
    : undefined;

  return {
    category,
    ...(isChallenged !== true && isCarriedChallenged !== true ?
      {}
    : {challenged: true}),
    ...(deferral === undefined ?
      {}
    : {
        deferral: {
          by: deferral.by,
          criterion: deferral.criterion,
          unreachable: deferral.unreachable,
        },
      }),
    ...(failureScenario === '' ? {} : {failure_scenario: failureScenario}),
    file,
    ...ownFixRecordFields(held),
    id,
    ...(line === undefined ? {} : {line}),
    ...(fixerNotes.length === 0 ? {} : {notes: fixerNotes}),
    outcome,
    ...(question === undefined ? {} : {question}),
    ...(raisedAt === undefined ? {} : {raised_at: raisedAt}),
    ...(requirement === undefined ?
      {}
    : {
        requirement: {
          ...(isAdmittedClaim(held) ? {admitted: true} : {}),
          ...requirement,
        },
      }),
    severity,
    ...(isSibling === true || source === 'sibling' ? {sibling: true} : {}),
    summary,
    ...(recordedLine === undefined ? {} : {unsettled: recordedLine}),
  };
};

/**
 * A finding a scoped review re-checks. The review echoes its id on a re-report,
 * and a later run keeps the id, so a re-report is not a new finding; one handed
 * on without its id comes back as new.
 */
export type PriorFinding = RecordFinding;

// Leaves out a security finding, and one no review can settle.
const isHandedOn = (finding: Finding): boolean =>
  !finding.isSecurity && !isSettledByCheck(finding);

// Open findings, and fixed ones: a `fixed` outcome is only the fixer's claim,
// which a review is there to test.
const isRecheckable = (finding: Finding): boolean =>
  isHandedOn(finding) &&
  (finding.outcome === 'open' || finding.outcome === 'fixed');

// What a run leaves standing once it has settled its open findings. A narrow
// run holds one in its own state only once a review re-reports it, so the
// record must carry them.
// subset of .gaia/cli/src/audit/state.ts#findingOutcomes
export const LEFT_STANDING: readonly Finding['outcome'][] = [
  'polish',
  'protected',
  'recorded',
  'scope-exceeded',
];

/** The findings a later run's review re-checks: no weak test, whose verdict the ledger keeps. */
export const recheckFindings = (
  findings: readonly Finding[]
): RecordFinding[] =>
  findings
    .filter((finding) => isHandedOn(finding) && !isWeakTest(finding))
    .filter(
      (finding) =>
        isRecheckable(finding) ||
        LEFT_STANDING.includes(finding.outcome) ||
        finding.outcome === 'deferred'
    )
    .map(toRecordFinding);

/**
 * Every finding of the run `isHandedOn` allows, settled ones included, with its
 * id: a fix review that re-reads the code they are in
 * would otherwise raise each again as new. `absorbReReport` (re-report.ts)
 * decides what a re-report by id reopens.
 */
export const heldRunFindings = (findings: readonly Finding[]): PriorFinding[] =>
  findings.filter(isHandedOn).map(toRecordFinding);

/** The findings a scoped review in this run re-checks, with their ids. */
export const recheckRunFindings = (
  findings: readonly Finding[]
): PriorFinding[] =>
  findings.filter(isRecheckable).map((finding) => toRecordFinding(finding));
