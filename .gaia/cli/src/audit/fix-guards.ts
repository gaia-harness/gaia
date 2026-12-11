/**
 * Checks a fix's uncommitted tree must pass before it commits. A failing
 * check abandons the fix, so its edits are reset and never pushed.
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {porcelainZPaths} from '../util/git-status.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import {tryReadEnforcementPaths} from './fix-routing.js';
import {changedPaths, unprovableModePaths} from './path-classes.js';
import {whyNotProse} from './prose-only.js';
import {isMachinery, signalPathMatcher} from './signal.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent} from './state.js';
import {git, showAt} from './step-helpers.js';

/** A check on the fix's uncommitted tree: the refusal, or undefined. */
export type FixTreeCheck = (context: FlowContext) => FixAbandoned | undefined;

// Shorter lines (a heading, a label) match too much of the tree as substrings,
// so a file holds one only as a whole line.
const MINIMUM_APPROVED_LINE_LENGTH = 12;

// A short line more files than this hold (a `fi`, a `Done.`) is common text:
// removing one says nothing about approved wording.
const MAXIMUM_SHORT_LINE_HOLDERS = 5;

// Quote, comment, heading and list markers: a wrapped line carries them
// mid-sentence once its lines are joined.
const withoutMarkers = (line: string): string =>
  line
    .replace(/^\s*(?:(?:>|\/\/|#+|\*(?!\*))\s*)+/, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .trim();

const lineHash = (line: string): string =>
  createHash('sha256').update(line).digest('hex').slice(0, 12);

/** The approved lines long enough to find in running text, markers stripped. */
export const approvedLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => withoutMarkers(line))
    .filter((line) => line.length >= MINIMUM_APPROVED_LINE_LENGTH);

// The lines of words under the length floor; a fence or a rule holds no wording.
const shortLines = (text: string): string[] =>
  text
    .split('\n')
    .filter((line) => !/^\s*(?:`{3}|~{3})/.test(line))
    .map((line) => withoutMarkers(line))
    .filter(
      (line) =>
        line.length < MINIMUM_APPROVED_LINE_LENGTH && /[\p{L}\p{N}]/u.test(line)
    );

/** A text with its wrapping taken out, so a reflowed sentence still matches. */
const unwrapped = (text: string): string =>
  text
    .split('\n')
    .map((line) => withoutMarkers(line))
    .join(' ')
    .replaceAll(/\s+/g, ' ');

/** Whether a file's text still holds an approved line. */
type Holds = (text: string, line: string) => boolean;

const holdsSentence: Holds = (text, line) =>
  unwrapped(text).includes(unwrapped(line));

const holdsWholeLine: Holds = (text, line) =>
  text.split('\n').some((candidate) => withoutMarkers(candidate) === line);

// The longest words narrow the files read without depending on where a file
// wraps the line.
const SEARCH_WORDS = 3;

const wordPatterns = (line: string): string[] => [
  '-F',
  '--all-match',
  ...line
    .split(/\s+/)
    .toSorted((first, second) => second.length - first.length)
    .slice(0, SEARCH_WORDS)
    .flatMap((word) => ['-e', word]),
];

// A short line's words sit in nearly every file, so git matches the whole line.
// The marker prefix is wider than `withoutMarkers`; `holds` settles each hit.
const wholeLinePattern = (line: string): string[] => {
  const literal = line.replaceAll(/[$()*+.?[\\^{|]/g, String.raw`\$&`);

  return [
    '-E',
    '-e',
    String.raw`^[[:space:]]*((>|//|#+|\*)[[:space:]]*)*(([-*+]|[0-9]+[.)])[[:space:]]+)?${literal}[[:space:]]*$`,
  ];
};

/** The files at HEAD that match `patterns` and hold `line`. */
const filesHolding = (
  context: FlowContext,
  line: string,
  {holds, patterns}: {holds: Holds; patterns: string[]}
): string[] => {
  const found = git(
    context,
    ...gitZArgs('grep', ['-l', '-I', ...patterns, 'HEAD'])
  );

  // Exit 1 is "no match".
  if (found.exitCode === 1) return [];

  // The stderr stays in the local record: the shown reason is published.
  if (found.exitCode !== 0) {
    throw new FixAbandoned(
      `git grep failed: ${found.stderr.trim()}`,
      'the approved wording check could not run'
    );
  }

  return splitZStream(found.stdout)
    .map((entry) => entry.replace(/^HEAD:/, ''))
    .filter((file) => holds(showAt(context, 'HEAD', file) ?? '', line));
};

// Once per line: every fix of a run checks the same approved text.
const recordUnchecked = (
  context: FlowContext,
  line: string,
  where: string
): void => {
  const summary = `approved wording found in ${where}, so no fix is checked against it: "${line}"`;
  const {leftovers} = context.state;

  if (leftovers.some((leftover) => leftover.summary === summary)) return;

  // The hash keeps one line's debt key apart from another's.
  leftovers.push({
    class: `audit-approved-wording-unchecked-${lineHash(line)}`,
    line: 0,
    path: '-',
    summary,
  });
  logEvent(context, {kind: 'approved-wording-unfound'});
};

/**
 * Each file that holds an approved line in HEAD must still hold it after the
 * fix. A line no file holds, or a short one many files hold, cannot be checked,
 * so it is recorded for a person.
 */
export const approvedWordingCheck: FixTreeCheck = (context) => {
  const text =
    context.approvedFile === undefined || context.approvedFile === '' ?
      undefined
    : context.effects.readFile(context.approvedFile);

  if (text === undefined) return undefined;

  const lostFrom = new Set<string>();

  const isLost = (
    line: string,
    holds: Holds,
    holders: readonly string[]
  ): boolean => {
    if (holders.length === 0) recordUnchecked(context, line, 'no file');

    const lost = holders.filter(
      (file) =>
        !holds(
          context.effects.readFile(path.join(context.root, file)) ?? '',
          line
        )
    );

    for (const file of lost) lostFrom.add(file);

    return lost.length > 0;
  };

  const isShortLineLost = (line: string): boolean => {
    const holders = filesHolding(context, line, {
      holds: holdsWholeLine,
      patterns: wholeLinePattern(line),
    });

    if (holders.length <= MAXIMUM_SHORT_LINE_HOLDERS) {
      return isLost(line, holdsWholeLine, holders);
    }

    recordUnchecked(
      context,
      line,
      `more than ${MAXIMUM_SHORT_LINE_HOLDERS} files`
    );

    return false;
  };

  const missing = [
    ...approvedLines(text).filter((line) =>
      isLost(
        line,
        holdsSentence,
        filesHolding(context, line, {
          holds: holdsSentence,
          patterns: wordPatterns(line),
        })
      )
    ),
    ...shortLines(text).filter((line) => isShortLineLost(line)),
  ];

  if (missing.length === 0) return undefined;

  const abandoned = new FixAbandoned(
    `the fix changed approved wording: "${missing[0] ?? ''}"`,
    'it changed maintainer-approved wording',
    {kind: 'approved-wording', lines: missing}
  );

  abandoned.lostFrom = [...lostFrom];

  return abandoned;
};

/**
 * Turns the findings whose repair changed approved wording into questions for
 * a person, and returns them: each stays open, whatever its severity, since
 * the run parks on them. `touches` says which findings those are; when it
 * names none of the open ones, no repair can be told apart, so all are asked.
 */
export const askAboutApprovedWording = (
  findings: readonly Finding[],
  lines: readonly string[],
  touches: (finding: Finding) => boolean = () => true
): Finding[] => {
  const open = findings.filter((candidate) => candidate.outcome === 'open');
  const responsible = open.filter((candidate) => touches(candidate));
  const asked = responsible.length === 0 ? open : responsible;

  for (const finding of asked) {
    finding.question = `Its repair changes maintainer-approved wording ("${lines[0] ?? ''}"): may that wording change?`;
  }

  return asked;
};

/** Paths the fix changed and has not committed, untracked ones included. */
const uncommittedPaths = (context: FlowContext): string[] | undefined => {
  const status = git(
    context,
    ...gitZArgs('status', ['--porcelain', '--untracked-files=all'])
  );

  return status.exitCode === 0 ? porcelainZPaths(status.stdout) : undefined;
};

const needsCode = (why: string): FixAbandoned =>
  new FixAbandoned(
    `the prose fix is not prose only: ${why}`,
    'its repair needs a code change',
    {kind: 'needs-code', why}
  );

const unofferedMachinery = (why: string): FixAbandoned =>
  new FixAbandoned(
    `the fix touches a path no specialist audit was offered for: ${why}`,
    'it touches a path no specialist audit was offered for',
    {kind: 'unoffered-machinery', why}
  );

/**
 * In a default audit, a fix made after the specialist-audit signal may not
 * change a path the signal fires on (audit machinery, an enforcement path, a
 * `specialist` glob) unless the branch changed it when the signal read it: the
 * offer a person answered, if any, never named it. A specialist run leaves no
 * offer to protect, and the signal reads what was fixed before it.
 */
const unofferedMachineryCheck: FixTreeCheck = (context) => {
  const {route, signalHead, specialistAuditSignal} = context.state;
  const isBeforeSignal =
    route === 'default' && specialistAuditSignal === undefined;

  if (route === 'specialist' || route === 'light' || isBeforeSignal) {
    return undefined;
  }

  const paths = uncommittedPaths(context);

  if (paths === undefined) {
    return unofferedMachinery('the changed paths could not be read');
  }

  // The signal's own head, since HEAD holds the driver's later commits. It is
  // unset only where no signal was read.
  const offered = changedPaths(
    context,
    `${context.base}...${signalHead ?? 'HEAD'}`
  );

  if (offered === undefined) {
    return unofferedMachinery('the offered paths could not be read');
  }

  const enforcementPaths = tryReadEnforcementPaths(context);

  // The signal fires on an unread list, so no path can be cleared against it.
  if (enforcementPaths === undefined) {
    return unofferedMachinery('the enforcement list could not be read');
  }

  const isSignalPath = signalPathMatcher(context, enforcementPaths);
  const file = paths.find(
    (candidate) => isSignalPath(candidate) && !offered.includes(candidate)
  );

  if (file === undefined) return undefined;

  const kind =
    isMachinery(file) ?
      "the audit's own machinery"
    : 'a path the specialist audit signals on';

  return unofferedMachinery(
    `${file} is ${kind}, which this branch does not change`
  );
};

/**
 * A check that the fix changed only prose. The run audits the branch itself,
 * so a JSX edit that is provably comment only passes; any other change the
 * proof cannot read is refused.
 */
export const proseOnlyCheck: FixTreeCheck = (context) => {
  const paths = uncommittedPaths(context);

  if (paths === undefined) {
    return needsCode('the changed paths could not be read');
  }

  const unprovable = unprovableModePaths(context, 'HEAD');

  if (unprovable === undefined) {
    return needsCode('the file modes could not be read');
  }

  for (const file of paths) {
    if (unprovable.has(file)) {
      return needsCode(
        `${file} changes its file mode, or is a link or submodule`
      );
    }

    const why = whyNotProse({
      after: context.effects.readFile(path.join(context.root, file)),
      before: showAt(context, 'HEAD', file),
      canProveJsxComments: true,
      file,
    });

    if (why !== undefined) return needsCode(why);
  }

  return undefined;
};

/**
 * The checks every fix's tree must pass: approved wording and unoffered
 * machinery always, and for the prose loop's fix (label `prose`), that the fix
 * is prose only. That fix may edit instruction prose and protected paths; on
 * the default route only the loop's recheck and the final gate read that
 * commit.
 */
export const fixTreeChecks = (label: string): FixTreeCheck[] =>
  label === 'prose' ?
    [approvedWordingCheck, unofferedMachineryCheck, proseOnlyCheck]
  : [approvedWordingCheck, unofferedMachineryCheck];
