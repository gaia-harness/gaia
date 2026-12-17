import picomatch from 'picomatch';
/**
 * The review: one read-only `/code-review` call over a commit range, with the
 * brief, the severity request and every checklist whose globs the range
 * touches appended, and its findings added to the audit's state.
 */
import path from 'node:path';
import {splitFrontmatter} from '../fitness/markdown.js';
import {isAcceptKey} from './accept.js';
import {threatModelFile} from './machinery.js';
import {minorLimits} from './minor-limits.js';
import {AuditStop, readPrompt} from './model.js';
import {absorbReReport, isCarried, namedSeverity} from './re-report.js';
import {
  branchFiles,
  growIndex,
  repoRelative,
  trackedFiles,
  trackedPath,
} from './repo-relative.js';
import type {TrackedIndex} from './repo-relative.js';
import type {ReviewScope} from './review-scope.js';
import {markRunSecurity, runSecuritySet} from './run-security.js';
import {scopePrompt} from './scope-prompt.js';
import {markSecuritySeen} from './security-seen.js';
import type {Finding, FlowContext, Severity} from './state.js';
import {logEvent, severities} from './state.js';
import {callStep, git, parseArray, stringOrEmpty} from './step-helpers.js';

const CHECKLIST_DIRECTORY = '.gaia/audit/checklists';

type Checklist = {
  body: string;
  isMaintainerOnly: boolean;
  matches: (changedPath: string) => boolean;
  name: string;
};

const readChecklist = (context: FlowContext, fileName: string): Checklist => {
  const file = path.join(context.machineryRoot, CHECKLIST_DIRECTORY, fileName);
  const text = context.effects.readFile(file);

  if (text === undefined) {
    throw new Error(`cannot read the ${fileName} checklist`);
  }

  const frontmatter = splitFrontmatter(text);
  const {audience, globs} = frontmatter.data;

  if (
    !frontmatter.ok ||
    !Array.isArray(globs) ||
    globs.length === 0 ||
    !globs.every((glob) => typeof glob === 'string') ||
    (audience !== 'all' && audience !== 'maintainer')
  ) {
    throw new Error(`the ${fileName} checklist has no valid globs or audience`);
  }

  return {
    body: text
      .split('\n')
      .slice(frontmatter.bodyStartLine - 1)
      .join('\n')
      .trim(),
    isMaintainerOnly: audience === 'maintainer',
    matches: picomatch(globs, {dot: true}),
    name: fileName,
  };
};

/**
 * The checklists for the changed paths, the ones every repo gets ahead of the
 * maintainer ones: the maintainer shell list points back at the shell items,
 * so those must come first.
 */
const matchedChecklists = (
  context: FlowContext,
  changedPaths: readonly string[]
): Checklist[] => {
  const directory = path.join(context.machineryRoot, CHECKLIST_DIRECTORY);
  const listed = context.effects.run('ls', ['-1', directory]);

  if (listed.exitCode !== 0) {
    throw new Error('cannot list the review checklists');
  }

  return listed.stdout
    .split('\n')
    .filter((fileName) => fileName.endsWith('.md'))
    .toSorted((first, second) => first.localeCompare(second))
    .map((fileName) => readChecklist(context, fileName))
    .filter(
      (checklist) =>
        (!checklist.isMaintainerOnly || context.isMaintainerRepo) &&
        changedPaths.some((changedPath) => checklist.matches(changedPath))
    )
    .toSorted(
      (first, second) =>
        Number(first.isMaintainerOnly) - Number(second.isMaintainerOnly)
    );
};

const changedPathsOf = (
  context: FlowContext,
  step: string,
  range: string
): string[] => {
  const changed = context.effects.run('git', [
    '-C',
    context.root,
    'diff',
    '--name-only',
    '--no-renames',
    range,
  ]);

  if (changed.exitCode !== 0) {
    throw new AuditStop(
      'parked',
      `${step}: the paths ${range} changed could not be read`
    );
  }

  return changed.stdout.split('\n').filter((line) => line !== '');
};

const reviewPrompt = (
  context: FlowContext,
  {range, scope, step}: {range: string; scope?: ReviewScope; step: string}
): string => {
  const {briefFile, hasRequirements, machineryRoot} = context;
  const checklists = matchedChecklists(
    context,
    changedPathsOf(context, step, range)
  );

  return [
    `/code-review high --max-findings all ${range}`,
    ...(hasRequirements ?
      [
        readPrompt(context, 'review-brief', {
          BRIEF_FILE: briefFile,
        }).trim(),
      ]
    : []),
    readPrompt(context, 'review', {
      THREAT_MODEL_FILE: threatModelFile(machineryRoot),
    }).trim(),
    ...minorLimits(context),
    ...(scope === undefined ? [] : [scopePrompt(context, scope)]),
    ...checklists.map(({body}) => body),
  ].join('\n\n');
};

/**
 * The last JSON array in a review's text: the last fenced block that parses
 * as one, else the text from the last line opening with `[` to the last `]`.
 */
const lastJsonArray = (text: string): undefined | unknown[] => {
  const fenced = [...text.matchAll(/```(?:json)?[ \t]*\n([\s\S]*?)```/g)]
    .map((match) => match[1] ?? '')
    .toReversed();

  for (const candidate of fenced) {
    const parsed = parseArray(candidate);

    if (parsed !== undefined) return parsed;
  }

  const lineStart = text.lastIndexOf('\n[');

  if (lineStart !== -1) {
    return parseArray(text.slice(lineStart + 1, text.lastIndexOf(']') + 1));
  }

  return text.startsWith('[') ?
      parseArray(text.slice(0, text.lastIndexOf(']') + 1))
    : undefined;
};

const readSeverity = (value: unknown): Severity =>
  namedSeverity(value) ?? 'Major';

type TrackedListing = {isUnlisted: boolean; tracked: TrackedIndex | undefined};

// The run's one index and the head it last took files at.
const runIndex = new WeakMap<
  FlowContext['state'],
  {head: string; tracked: TrackedIndex}
>();

/**
 * The tracked set for one add, built once per run and only ever grown, so a
 * file a fix commit deletes or renames stays in it. A moved head adds the
 * files the branch changes, for those a fix commit created. A finding added
 * while git could not list takes its tracked file once it can, so all of a
 * run's findings compare by one key. A failed listing marks every earlier
 * finding `isUnlisted`, so it counts for the whole run even when the add it
 * failed on creates none. An unread head lists again.
 */
const runTrackedFiles = (
  context: FlowContext,
  head: string
): TrackedListing => {
  const built = runIndex.get(context.state);

  if (built !== undefined && head !== '' && head === built.head) {
    return {isUnlisted: false, tracked: built.tracked};
  }

  const listed =
    built === undefined ? trackedFiles(context) : branchFiles(context);

  if (listed === undefined) {
    for (const finding of context.state.findings) finding.isUnlisted = true;

    return {isUnlisted: true, tracked: built?.tracked};
  }

  const tracked = built?.tracked ?? {files: new Set<string>(), longest: 0};
  const sizeBefore = tracked.files.size;

  growIndex(tracked, listed);
  runIndex.set(context.state, {head, tracked});

  // No new path means no unmatched finding can match now.
  if (tracked.files.size > sizeBefore) {
    for (const finding of context.state.findings) {
      const trackedFile =
        finding.trackedFile ?? trackedPath(finding.file, tracked);

      if (trackedFile !== undefined) finding.trackedFile = trackedFile;
    }
  }

  return {isUnlisted: false, tracked};
};

/**
 * Adds a reviewer's raw findings to the audit's state as open findings and
 * returns the ones it added, after any carried finding a re-report brought
 * into the run still open, so each flow fixes it. A re-report by id and file
 * adds no new finding; an entry reusing an id for another file is added, and
 * one flagging security there also marks the original. An unknown
 * severity reads as Major so it is challenged. Every stage adds through here,
 * so each applies this run's security set.
 */
export const addFindings = (
  context: FlowContext,
  source: string,
  raw: readonly unknown[]
): Finding[] => {
  const {everyAccept = [], findings, tier: plan} = context.state;
  // The commit the finding's `line` counts in, since a later fix shifts lines.
  const head = git(context, 'rev-parse', 'HEAD');
  const sha = head.stdout.trim();
  // A SHA-1 or a SHA-256 object id.
  const raisedAt =
    head.exitCode === 0 && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha) ?
      sha
    : '';
  // Numbered past every id this run holds or carries, so a new finding never
  // takes the id a review echoes for a carried one.
  let count = Math.max(
    0,
    ...[
      ...findings.map((finding) => finding.id),
      ...(plan === undefined || plan.tier === 'full' ?
        []
      : plan.priorFindings.map((finding) => finding.id ?? '')),
    ]
      .filter((id) => id.startsWith(`${source}#`))
      .map((id) => Number(id.slice(source.length + 1)) || 0)
  );
  const {isUnlisted, tracked} =
    raw.length === 0 ?
      {isUnlisted: false, tracked: undefined}
    : runTrackedFiles(context, raisedAt);
  const reFlagged: Finding[] = [];
  const adopted: Finding[] = [];
  // One finding per accept key: a second entry echoing it is numbered as new.
  const keyed = new Set<string>();
  const added = raw
    .filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    )
    .filter((entry) => {
      const reReport = absorbReReport(context, entry, tracked);

      if (reReport === undefined) return true;

      if (entry.security === true) reFlagged.push(reReport.original);
      if (reReport.isAdopted) adopted.push(reReport.original);

      return reReport.isElsewhere;
    })
    .map((entry): Finding => {
      const file = repoRelative(context, stringOrEmpty(entry.file));
      const trackedFile = trackedPath(file, tracked);
      // An accept key the review echoes stays the id, so the accept settles it.
      const key =
        isAcceptKey(everyAccept, entry.id, file) && !keyed.has(entry.id) ?
          entry.id
        : undefined;

      if (key === undefined) count += 1;
      else keyed.add(key);

      return {
        category: stringOrEmpty(entry.category) || 'defect',
        failureScenario: stringOrEmpty(entry.failure_scenario),
        file,
        id: key ?? `${source}#${count}`,
        isFlaggedSecurity: entry.security === true,
        isSecurity: entry.security === true,
        ...(entry.sibling === true ? {isSibling: true} : {}),
        line: Number.isInteger(entry.line) ? (entry.line as number) : undefined,
        notes: [],
        outcome: 'open',
        ...(raisedAt === '' ? {} : {raisedAt}),
        severity: readSeverity(entry.severity),
        source,
        summary: stringOrEmpty(entry.summary),
        ...(trackedFile === undefined ? {} : {trackedFile}),
        ...(isUnlisted ? {isUnlisted: true} : {}),
      };
    });

  findings.push(...added);
  // Every finding, new and earlier: two findings of one answer that share a
  // file agree, and a later stage picks public or private wording from the
  // mark before the publish backstop runs.
  markRunSecurity(findings, runSecuritySet(findings));

  // Written before anything publishes, whatever the verdict.
  if ([...reFlagged, ...added].some((finding) => finding.isSecurity)) {
    markSecuritySeen(context);
  }

  return [...adopted.filter((finding) => finding.outcome === 'open'), ...added];
};

/**
 * Reviews `range` once, retrying an unreadable answer once before parking;
 * with a scope, only its hunks and the findings it re-checks.
 */
export const runReview = async (
  context: FlowContext,
  {label, scope, step}: {label: string; scope?: ReviewScope; step: string},
  range: string
): Promise<Finding[]> => {
  const prompt = reviewPrompt(context, {range, scope, step});
  const attempts = [
    {label, step},
    {label: `${label} (retry)`, step: `${step}-retry`},
  ];

  for (const attempt of attempts) {
    // eslint-disable-next-line no-await-in-loop -- the retry runs only after the first answer proves unreadable
    const result = await callStep(context, {
      kind: 'review',
      label: attempt.label,
      model: 'opus',
      prompt,
      shape: 'readOnly',
      step: attempt.step,
    });

    const raw = result.isOk ? lastJsonArray(result.result) : undefined;

    if (raw !== undefined) {
      const findings = addFindings(context, step, raw);
      const raised = findings.filter((finding) => !isCarried(context, finding));

      logEvent(context, {
        bySeverity: Object.fromEntries(
          severities.map((tier) => [
            tier,
            raised.filter((finding) => finding.severity === tier).length,
          ])
        ),
        findings: raised.length,
        kind: 'review',
        range,
        step,
      });

      return findings;
    }

    logEvent(context, {kind: 'review-unreadable', step: attempt.step});
  }

  throw new AuditStop(
    'parked',
    `${step}: the review returned no findings list twice`
  );
};
