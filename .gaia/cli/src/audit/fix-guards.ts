/**
 * Checks a fix's uncommitted tree must pass before it commits. A check that
 * fails abandons the fix, so its edits are reset and never pushed, unless
 * undoing a line-limit split makes it pass (`gateWithRepairs`).
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {porcelainZPaths} from '../util/git-status.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {fenceMark} from './approved-wording.js';
import {DATA_EXTENSION, DATA_FOLDER, isDocumentation} from './comment-only.js';
import {FixAbandoned} from './fix-abandoned.js';
import {tryReadEnforcementPaths} from './fix-routing.js';
import {changedPaths} from './path-classes.js';
import {isMachinery, signalPathMatcher} from './signal.js';
import type {Finding, FlowContext} from './state.js';
import {isSpecialistRoute, logEvent} from './state.js';
import {git, showAt} from './step-helpers.js';
import {isTestFile} from './tier-prose.js';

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
    // Trimmed first: a fence nested in a list item sits deeper than three spaces.
    .filter((line) => fenceMark(line.trimStart()) === undefined)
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
  // Colour codes would stop the `HEAD:` prefix from being stripped.
  const found = git(
    context,
    ...gitZArgs('grep', ['--no-color', '-l', '-I', ...patterns, 'HEAD'])
  );

  // Exit 1 is "no match".
  if (found.exitCode === 1) return [];

  // The stderr stays in the local event: the shown reason is recorded and published.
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
 * a person, and returns them: each stays open, whatever its severity, for the
 * park that quotes it; a fix of authored Minors alone records them instead.
 * `touches` says which findings those are; when it names none of the open ones,
 * no repair can be told apart, so all are asked.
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
    delete finding.isQuestionCarried;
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

// `publicDetail` reaches the published park reason: the bare path, or one of
// the fixed sentences below, never the sentence `why` builds around a path.
const unofferedMachinery = (why: string, publicDetail: string): FixAbandoned =>
  new FixAbandoned(
    `the fix touches a path no specialist audit was offered for: ${why}`,
    'it touches a path no specialist audit was offered for',
    {kind: 'unoffered-machinery', publicDetail}
  );

const TEST_FOLDERS = new Set(['__tests__', 'tests']);

const TEXT_OR_IMAGE_FILE = /\.(?:avif|gif|ico|jpe?g|pdf|png|svg|txt|webp)$/i;

// Names what is not code: a list of languages would leave some out, and a
// script may have no extension.
const isCodeFile = (file: string): boolean =>
  !isDocumentation(file) &&
  !DATA_FOLDER.test(file) &&
  !DATA_EXTENSION.test(file) &&
  !TEXT_OR_IMAGE_FILE.test(file);

/** The folder of the code a test file covers: its own, or the one that holds its test folder. */
const testedFolder = (file: string): string => {
  const folder = path.posix.dirname(file);

  return TEST_FOLDERS.has(path.posix.basename(folder)) ?
      path.posix.dirname(folder)
    : folder;
};

/**
 * The paths a fix may not change now, because no specialist audit was offered
 * for them: in a default audit after the specialist-audit signal, a path the
 * signal fires on (audit machinery, an enforcement path, a `specialist` glob)
 * that the branch had not changed when the signal read it. `unread` says why
 * that cannot be told; undefined means no offer limits the fix, since a
 * specialist run leaves none to protect and the signal reads what was fixed
 * before it. A new test file beside code the branch had changed is allowed: it
 * changes no shipped behavior, and the offer already covered the code it tests.
 */
export const unofferedPaths = (
  context: FlowContext
): undefined | {isUnoffered: (file: string) => boolean} | {unread: string} => {
  const {route, signalHead, specialistAuditSignal} = context.state;
  const isBeforeSignal =
    route === 'default' && specialistAuditSignal === undefined;

  if (isSpecialistRoute(route) || isBeforeSignal) return undefined;

  // The signal's own head, since HEAD holds the driver's later commits. It is
  // unset only where no signal was read.
  const offeredHead = signalHead ?? 'HEAD';
  const offered = changedPaths(context, `${context.base}...${offeredHead}`);

  if (offered === undefined) {
    return {unread: 'the offered paths could not be read'};
  }

  const enforcementPaths = tryReadEnforcementPaths(context);

  // The signal fires on an unread list, so no path can be cleared against it.
  if (enforcementPaths === undefined) {
    return {unread: 'the enforcement list could not be read'};
  }

  const isSignalPath = signalPathMatcher(context, enforcementPaths);

  const changedFolders = new Set(
    offered
      .filter((file) => isCodeFile(file) && !isTestFile(file))
      .map((file) => path.posix.dirname(file))
  );

  const isNewTestOfOffered = (file: string): boolean =>
    isTestFile(file) &&
    changedFolders.has(testedFolder(file)) &&
    showAt(context, offeredHead, file) === undefined;

  return {
    isUnoffered: (file) =>
      isSignalPath(file) &&
      !offered.includes(file) &&
      !isNewTestOfOffered(file),
  };
};

/** Refuses a fix that changed one of the `unofferedPaths`. */
const unofferedMachineryCheck: FixTreeCheck = (context) => {
  const limit = unofferedPaths(context);

  if (limit === undefined) return undefined;

  if ('unread' in limit) {
    return unofferedMachinery(limit.unread, limit.unread);
  }

  const paths = uncommittedPaths(context);

  if (paths === undefined) {
    const unread = 'the changed paths could not be read';

    return unofferedMachinery(unread, unread);
  }

  const file = paths.find((candidate) => limit.isUnoffered(candidate));

  if (file === undefined) return undefined;

  const kind =
    isMachinery(file) ?
      "the audit's own machinery"
    : 'a path the specialist audit signals on';

  return unofferedMachinery(
    `${file} is ${kind}, which this branch does not change`,
    file
  );
};

/**
 * The checks every fix's tree must pass, whatever its label: the prose loop's
 * fix is a code change like any other, so it is held to the same checks and
 * re-reviewed wherever a code fix is.
 */
export const fixTreeChecks: readonly FixTreeCheck[] = [
  approvedWordingCheck,
  unofferedMachineryCheck,
];
