/**
 * The run's tier, planned before its first review. A rerun on a head whose
 * ancestor has a record from this pull request reviews only what changed
 * since that record (`delta`), or, when every change is proven prose only
 * after a clean record, runs the prose loop alone (`prose`). Anything the plan
 * cannot establish is `full`: a wrong narrow tier skips the review of a change.
 */
import path from 'node:path';
import {
  changedPaths,
  fullAuditReasons,
  instructionProseFor,
  modeChangedPaths,
  readPathClasses,
} from './path-classes.js';
import {whyNotProse} from './prose-only.js';
import type {
  AuditRecord,
  Finding,
  FlowContext,
  RecordFinding,
} from './state.js';
import {auditRecordSchema, recordDirectory} from './state.js';
import {git, parseJson, showAt} from './step-helpers.js';

export type TierPlan =
  | (TierScope & {reason: string; tier: 'delta' | 'prose'})
  | {reason: string; tier: 'full'};

/** The narrow tiers' scope: what changed since which record, and what it left. */
type TierScope = {
  ancestor: string;
  /** The ancestor's chain ran a PR review, so this run's covers only the delta. */
  isPrReviewed: boolean;
  /** The ancestor's own run took the specialist route. */
  isSpecialistSeed: boolean;
  /** Paths the branch changed since the ancestor, its catch-up merges left out. */
  paths: string[];
  priorFindings: RecordFinding[];
};

/** The prompt a scoped review appends; a merge base without it reviews in full. */
export const DELTA_PROMPT = 'review-delta';

/** Whether the merge base's machinery has the scoped review prompt. */
export const hasDeltaPrompt = (context: FlowContext): boolean =>
  context.effects.readFile(
    path.join(
      context.machineryRoot,
      '.gaia/audit/prompts',
      `${DELTA_PROMPT}.md`
    )
  ) !== undefined;

const full = (reason: string): TierPlan => ({reason, tier: 'full'});

const readRecord = (
  context: FlowContext,
  file: string
): AuditRecord | undefined => {
  const text = context.effects.readFile(file);

  if (text === undefined) return undefined;

  const parsed = auditRecordSchema.safeParse(parseJson(text));

  return parsed.success ? parsed.data : undefined;
};

const isAncestor = (context: FlowContext, head: string): boolean =>
  git(context, 'merge-base', '--is-ancestor', head, 'HEAD').exitCode === 0;

/**
 * The newest clean or parked record this pull request's main-checkout driver
 * wrote for a strict ancestor of HEAD, or undefined.
 */
const findAncestorRecord = (
  context: FlowContext,
  driver: string
): AuditRecord | undefined => {
  const directory = recordDirectory(context.mainRoot);
  const listed = context.effects.run('ls', ['-1', directory]);

  if (listed.exitCode !== 0) return undefined;

  const head = git(context, 'rev-parse', 'HEAD').stdout.trim();

  return listed.stdout
    .split('\n')
    .filter((name) => /^record-[0-9a-f]{40}\.json$/.test(name))
    .map((name) => readRecord(context, path.join(directory, name)))
    .filter(
      (record): record is AuditRecord =>
        record?.pr === context.pr &&
        record.driver === driver &&
        record.verdict !== 'interrupted' &&
        record.head !== head
    )
    .toSorted((first, second) =>
      second.written_at.localeCompare(first.written_at)
    )
    .find((record) => isAncestor(context, record.head));
};

/** Why the delta is not prose only, or undefined when every path is. */
const whyDeltaNotProse = (
  context: FlowContext,
  {
    ancestor,
    isInstruction,
    paths,
  }: {
    ancestor: string;
    isInstruction: (file: string) => boolean;
    paths: readonly string[];
  }
): string | undefined => {
  const modeChanged = modeChangedPaths(context, `${ancestor}..HEAD`);

  if (modeChanged === undefined) return 'the file modes could not be read';

  for (const file of paths) {
    if (modeChanged.has(file)) return `${file} changes its file mode`;

    const why = whyNotProse({
      after: showAt(context, 'HEAD', file),
      before: showAt(context, ancestor, file),
      file,
      isInstruction: isInstruction(file),
    });

    if (why !== undefined) return why;
  }

  return undefined;
};

/** Why nothing can be scoped from the record's run, if anything. */
const whyRecordUnusable = (
  record: AuditRecord,
  isSpecialist: boolean
): string | undefined => {
  if (record.security_park === true) return 'parked on a security finding';
  if (record.reviewed !== true) return 'stopped before its review finished';

  // A specialist has read nothing a default run reviewed.
  return isSpecialist && record.route !== 'specialist' ?
      'was not a specialist audit'
    : undefined;
};

/** Decides the run's tier; `driver` is the bundle the records must name. */
export const planTier = (
  context: FlowContext,
  driver: string,
  {isSpecialist = false}: {isSpecialist?: boolean} = {}
): TierPlan => {
  const classes = readPathClasses(context.effects, context.machineryRoot);

  if (!classes.ok || classes.classes.isLegacy) {
    return full('the merge base has no path classes');
  }

  if (!hasDeltaPrompt(context)) {
    return full('the merge base has no scoped review prompt');
  }

  const record = findAncestorRecord(context, driver);

  if (record === undefined) return full('no earlier record on this branch');

  const since = record.head.slice(0, 9);

  // A record written before tiers carried nothing to re-check.
  if (record.findings === undefined || record.security_park === undefined) {
    return full(`the record for ${since} predates scoped reruns`);
  }

  const unusable = whyRecordUnusable(record, isSpecialist);

  if (unusable !== undefined) return full(`the run on ${since} ${unusable}`);

  const sinceAncestor = changedPaths(context, `${record.head}..HEAD`);
  const onBranch = changedPaths(context, `${context.base}...HEAD`);

  if (sinceAncestor === undefined || onBranch === undefined) {
    return full('the changed paths could not be read');
  }

  const branchPaths = new Set(onBranch);
  const paths = sinceAncestor.filter((file) => branchPaths.has(file));

  if (paths.length === 0) {
    return full(`the branch changed nothing of its own since ${since}`);
  }

  const reasons = fullAuditReasons(context, paths);

  if (reasons.length > 0) return full(reasons[0] ?? 'a protected path changed');

  const scope: TierScope = {
    ancestor: record.head,
    isPrReviewed: record.pr_reviewed === true,
    isSpecialistSeed: record.route === 'specialist',
    paths,
    priorFindings: record.findings,
  };

  // A catch-up merge since the ancestor puts the base branch's changes in
  // `ancestor..HEAD`, which the prose loop reads whole.
  const merges = git(context, 'rev-list', '--merges', `${record.head}..HEAD`);
  const isLinear = merges.exitCode === 0 && merges.stdout.trim() === '';

  if (record.verdict === 'clean' && isLinear) {
    const why = whyDeltaNotProse(context, {
      ancestor: record.head,
      isInstruction: instructionProseFor(context, classes),
      paths,
    });

    if (why === undefined) {
      return {...scope, reason: `prose only since ${since}`, tier: 'prose'};
    }
  }

  return {...scope, reason: `changes since ${since}`, tier: 'delta'};
};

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
    .map(({file, line, severity, summary}) => ({
      file,
      ...(line === undefined ? {} : {line}),
      severity,
      summary,
    }));
