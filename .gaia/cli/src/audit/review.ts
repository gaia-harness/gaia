import picomatch from 'picomatch';
/**
 * The review: one read-only `/code-review` call over a commit range, with the
 * brief, the severity request and every checklist whose globs match a file it
 * reads appended, and its findings added to the audit's state.
 */
import path from 'node:path';
import {splitFrontmatter} from '../fitness/markdown.js';
import {recordedAccepts} from './accept-settle.js';
import {isAcceptKey} from './accept.js';
import {unfinishedPark} from './audit-stop.js';
import {lastFindingNumber} from './finding-numbers.js';
import {setFixFiles} from './fix-files.js';
import {threatModelFile} from './machinery.js';
import {readPrompt} from './model.js';
import {namedSeverity} from './named-severity.js';
import {
  addNote,
  isGradedNote,
  readNote,
  withSecurityMark,
} from './note-finding.js';
import {ownFixPart, reviewParts} from './prompt-parts.js';
import {absorbReReport, citedLine, ownFixFields} from './re-report.js';
import {
  branchFiles,
  growIndex,
  repoRelative,
  trackedFiles,
  trackedPath,
} from './repo-relative.js';
import type {TrackedIndex} from './repo-relative.js';
import {claimRequirement} from './requirement-claim.js';
import type {ReviewCall} from './run-review.js';
import {markRunSecurity, runSecuritySet} from './run-security.js';
import {scopePrompt} from './scope-prompt.js';
import {markSecuritySeen} from './security-seen.js';
import type {Finding, FlowContext, Severity} from './state.js';
import {headCommit, parseArray, stringOrEmpty} from './step-helpers.js';
import {recordUnnoticed} from './unnoticed-minor.js';
import {isWeakTestReport, recordStillWeak} from './weak-test-report.js';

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
 * The checklists for the reviewed paths, the ones every repo gets ahead of the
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
    throw unfinishedPark(
      `${step}: the paths ${range} changed could not be read`
    );
  }

  return changed.stdout.split('\n').filter((line) => line !== '');
};

export const reviewPrompt = (
  context: FlowContext,
  {
    descriptionFile,
    fixRange,
    isOwnFix = false,
    range,
    scope,
    step,
  }: Omit<ReviewCall, 'label'> & {range: string}
): string => {
  const {briefFile, hasRequirements, machineryRoot} = context;
  const checklists = matchedChecklists(context, [
    ...changedPathsOf(context, step, range),
    ...(scope?.fullFiles ?? []),
  ]);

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
    ...reviewParts(context, descriptionFile),
    ...(scope === undefined ? [] : [scopePrompt(context, scope)]),
    ...(isOwnFix ? ownFixPart(context, fixRange) : []),
    ...checklists.map(({body}) => body),
  ].join('\n\n');
};

/**
 * The last JSON array in a review's text: the last fenced block that parses
 * as one, else the text from the last line opening with `[` to the last `]`.
 */
export const lastJsonArray = (text: string): undefined | unknown[] => {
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

// A note that is not kept as one is a Minor, a security one included: its flag,
// not its severity, sends it to the security handling.
const readSeverity = (entry: Record<string, unknown>): Severity =>
  isGradedNote(entry) ? 'Minor' : (namedSeverity(entry.severity) ?? 'Major');

// A finding with no summary is stated by its scenario: an accept matches by the
// summary, and a blank one says nothing of which defect it is.
export const summaryOf = (entry: Record<string, unknown>): string =>
  [entry.summary, entry.failure_scenario]
    .map(stringOrEmpty)
    .find((text) => text.trim() !== '') ?? '';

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
 * severity reads as Major so it is challenged. A note is kept apart and is not
 * among the returned findings; a Minor no user would notice is, recorded. Every
 * stage adds through here, so each applies this run's security set.
 */
export const addFindings = (
  context: FlowContext,
  source: string,
  raw: readonly unknown[]
): Finding[] => {
  const {everyAccept = [], findings} = context.state;
  // The commit the finding's `line` counts in, since a later fix shifts lines.
  const raisedAt = headCommit(context);
  let count = lastFindingNumber(context.state, source);
  const {isUnlisted, tracked} =
    raw.length === 0 ?
      {isUnlisted: false, tracked: undefined}
    : runTrackedFiles(context, raisedAt);
  const reFlagged: Finding[] = [];
  const adopted: Finding[] = [];
  // One finding per accept key: a second entry echoing it is numbered as new.
  const keyed = new Set<string>();
  const entries = new Map<Finding, Record<string, unknown>>();
  const added = raw
    .filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    )
    .map(withSecurityMark)
    .filter((entry) => {
      // Whatever else it names, one that does not say the fix worked says the
      // weak test it is filed under is still weak.
      if (entry.worked_before !== true) recordStillWeak(context.state, entry);

      return !isWeakTestReport(entry);
    })
    .filter((entry) => {
      const reReport = absorbReReport(context, entry, tracked);

      if (reReport === undefined) return true;

      if (entry.security === true) reFlagged.push(reReport.original);
      if (reReport.isAdopted) adopted.push(reReport.original);

      return reReport.isElsewhere;
    })
    .flatMap((entry): Finding[] => {
      const file = repoRelative(context, stringOrEmpty(entry.file));
      const trackedFile = trackedPath(file, tracked);
      // An accept key the review echoes stays the id, so the accept settles it.
      const key =
        isAcceptKey(everyAccept, entry.id, file) && !keyed.has(entry.id) ?
          entry.id
        : undefined;

      const note =
        key === undefined ?
          readNote(entry, {
            file,
            source,
            ...(trackedFile === undefined ? {} : {trackedFile}),
            ...(isUnlisted ? {isUnlisted: true} : {}),
          })
        : undefined;

      if (note !== undefined) {
        addNote(context, note);

        return [];
      }

      if (key === undefined) count += 1;
      else keyed.add(key);

      const finding: Finding = {
        category: stringOrEmpty(entry.category) || 'defect',
        failureScenario: stringOrEmpty(entry.failure_scenario),
        file,
        id: key ?? `${source}#${count}`,
        isFlaggedSecurity: entry.security === true,
        isSecurity: entry.security === true,
        ...(entry.sibling === true ? {isSibling: true} : {}),
        ...ownFixFields(entry),
        line: citedLine(entry.line),
        notes: [],
        outcome: 'open',
        ...(raisedAt === '' ? {} : {raisedAt}),
        severity: readSeverity(entry),
        source,
        summary: summaryOf(entry),
        ...(trackedFile === undefined ? {} : {trackedFile}),
        ...(isUnlisted ? {isUnlisted: true} : {}),
      };

      setFixFiles(finding, entry.fix_files);
      claimRequirement(context, finding, entry.requirement);
      // An accept settles the one that echoes its key.
      if (key === undefined) entries.set(finding, entry);

      return [finding];
    });

  findings.push(...added);
  // Every finding, new and earlier: two findings of one answer that share a
  // file agree, and a later stage picks public or private wording from the
  // mark before the publish backstop runs.
  markRunSecurity(
    findings,
    runSecuritySet(findings, recordedAccepts(context.state))
  );

  for (const [finding, entry] of entries) recordUnnoticed(finding, entry);

  // Written before anything publishes, whatever the verdict.
  if ([...reFlagged, ...added].some((finding) => finding.isSecurity)) {
    markSecuritySeen(context);
  }

  return [...adopted.filter((finding) => finding.outcome === 'open'), ...added];
};
