/**
 * The bundle of the pull request the PR reviewer reads: the whole pull request,
 * or on a narrow run only the changes since the last PR review.
 */
import path from 'node:path';
import {unfinishedPark} from './audit-stop.js';
import {ownMergeDiffSince} from './follow-up.js';
import {readPrompt} from './model.js';
import {recheckRunFindings, writeReviewScope} from './review-scope.js';
import {holdsSecurity} from './run-security.js';
import type {FlowContext} from './state.js';
import {logEvent, PR_BODY_FILE} from './state.js';
import {branchChangesSince} from './tier-paths.js';
import {DELTA_PROMPT} from './tier.js';

/** A machinery script's path. */
export const script = (context: FlowContext, name: string): string =>
  path.join(context.machineryRoot, '.gaia/scripts', name);

/**
 * A narrow run whose earlier records ran a PR review narrows the bundle to
 * the changes since the head that review read, and returns the re-check
 * instruction the reviewer's prompt takes. Those changes hold a file a commit put
 * back to its state before a catch-up merge, which only the diff from git's own
 * merge shows. Any other run, and a run that holds a security finding, reviews
 * the whole pull request, as does one whose delta cannot be written.
 */
const narrowToDelta = (
  context: FlowContext,
  bundle: string
): string | undefined => {
  const plan = context.state.tier;

  if (
    plan === undefined ||
    plan.tier === 'full' ||
    plan.prReviewedHead === undefined ||
    holdsSecurity(context.state.findings)
  ) {
    return;
  }

  const since = plan.prReviewedHead;
  // Read now, not at planning: a fix of this run may have committed since.
  const sincePaths = branchChangesSince(context, since);

  if (sincePaths === undefined) return;

  // This reviewer judges the changelog, which a review of code need not read.
  const also = ownMergeDiffSince(context, since, {
    isChangelogKept: true,
    shown: sincePaths,
  });

  if (also === undefined) return;

  const paths = [...new Set([...sincePaths, ...also.paths])];

  // With no path the delta would be empty, so the whole pull request is read.
  if (paths.length === 0) return;

  const scope = writeReviewScope(context, {
    also,
    from: since,
    // In a file in both, the diff from `since` to HEAD would repeat the branch's
    // hunks, so what the base branch brought in is diffed up to git's own merge.
    // A conflicted file is not: any conflict markers would show as added lines.
    incoming: {
      paths: sincePaths.filter(
        (file) => also.paths.includes(file) && !also.conflicted.includes(file)
      ),
      to: also.from,
    },
    label: 'pr-review',
    paths: sincePaths.filter((file) => !also.paths.includes(file)),
    priorFindings: [
      ...recheckRunFindings(context.state.findings),
      // Only this reviewer can see the body the seed's findings are about.
      ...plan.priorFindings.filter((finding) => finding.file === PR_BODY_FILE),
    ],
    to: 'HEAD',
  });
  const delta =
    scope === undefined ? undefined : (
      context.effects.readFile(scope.contextFile)
    );

  if (scope === undefined || delta === undefined) return;

  const head = since.slice(0, 9);
  // Copied into the bundle: the reviewer may not read the audit folder.
  const priorFindingsFile = path.join(bundle, 'prior-findings.json');
  const diffFile = path.join(bundle, 'diff.patch');

  context.effects.writeFile(
    priorFindingsFile,
    context.effects.readFile(scope.priorFindingsFile) ?? '[]\n'
  );
  context.effects.writeFile(diffFile, delta);
  context.effects.writeFile(
    path.join(bundle, 'changed-files.txt'),
    `${paths.join('\n')}\n`
  );
  // bundle.md, which the reviewer reads first, says diff.patch is the diff
  // from the merge base; the reviewer's definition says this closing line
  // overrides it.
  context.effects.appendFile(
    path.join(bundle, 'bundle.md'),
    `\ndiff.patch and changed-files.txt start at ${head}, not at the merge base above.${
      also.paths.length === 0 ?
        ''
      : ` For these files diff.patch starts at git's own merge of ${head} and the base branch instead: ${also.paths.map((file) => JSON.stringify(file)).join(', ')}. For one that git merged without a conflict and HEAD also changes from ${head}, diff.patch also shows what that merge changed since ${head}. A generated file is only named there.`
    }\n`
  );
  context.effects.appendFile(
    path.join(bundle, 'spec.md'),
    `\n\nThis review covers only the changes since ${head}: an earlier run reviewed the pull request up to it. Each hunk in diff.patch is shown with its whole enclosing function or section.\n`
  );
  logEvent(context, {kind: 'pr-review-narrowed', since: head});

  return readPrompt(context, DELTA_PROMPT, {
    CONTEXT_FILE: diffFile,
    PRIOR_FINDINGS_FILE: priorFindingsFile,
  }).trim();
};

// Copied into the bundle: the reviewer may not read the audit folder.
export const DESIGN_CHOICES_COPY = 'design-choices.md';

/**
 * Writes the bundle the reviewer reads into `directory`, and the re-check
 * instruction when it is narrowed; parks when it cannot be built.
 */
export const buildBundle = (
  context: FlowContext,
  directory: string
): {bundle: string; recheck: string | undefined} => {
  const bundle = path.join(directory, 'bundle');
  const built = context.effects.run('bash', [
    script(context, 'pr-review-bundle.sh'),
    '--root',
    context.root,
    '--pr',
    String(context.pr),
    '--out',
    bundle,
  ]);

  if (built.exitCode !== 0) {
    logEvent(context, {
      exitCode: built.exitCode,
      kind: 'pr-review-bundle-failed',
      output: `${built.stdout}${built.stderr}`.trim().slice(-500),
    });

    throw unfinishedPark(
      `the PR review bundle failed (exit ${built.exitCode})`
    );
  }

  // The bundle's spec is the issues' text; the audit judges against the brief.
  const brief = context.effects.readFile(context.briefFile) ?? '';

  context.effects.writeFile(path.join(bundle, 'spec.md'), brief);
  context.effects.writeFile(
    path.join(bundle, DESIGN_CHOICES_COPY),
    context.designChoicesFile === undefined ?
      ''
    : (context.effects.readFile(context.designChoicesFile) ?? '')
  );
  const recheck = narrowToDelta(context, bundle);

  return {bundle, recheck};
};
