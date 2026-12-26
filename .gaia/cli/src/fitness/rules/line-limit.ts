import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  isLintExempt,
  isMarkedExempt,
  withoutExemptions,
} from '../../util/length-exemption.js';
import type {TextAtBase} from '../base-text.js';
import {
  HARNESS_CODE_GROWTH_FRACTION,
  HARNESS_CODE_LINE_BUDGET,
} from '../budgets.js';
import type {RuleContext} from '../context.js';
import {compareBytes} from '../markdown.js';
import type {RawFinding, RuleDefinition} from '../types.js';
import {newlineCount} from './authoring-helpers.js';

/**
 * The file only GAIA's own repository tracks; the release never ships it.
 * Adopters cannot split the harness files GAIA ships them, so the line limit
 * runs only where this marker is tracked.
 */
export const MAINTAINER_MARKER_PATH =
  '.claude/rules/maintainers/harness-triage-threshold.md';

const HARNESS_ROOTS = ['.claude/', '.gaia/', '.github/', 'apps/web/.claude/'];

const CODE_FILE = /\.(?:bash|bats|cjs|js|mjs|sh|ts)$/;

const WORKFLOW_FILE = /^\.github\/(?:actions|workflows)\/.+\.ya?ml$/;

// Captured data and sample projects, not code anyone reads as a test.
const FIXTURE_DIRECTORY = /(?:^|\/)(?:__snapshots__|fixtures|test-fixtures)\//;

const TEST_DIRECTORY = /(?:^|\/)(?:__tests__|test|tests)\//;

const TEST_FILE =
  /(?:\.bats|\.test\.ts|[.-]fixtures?\.ts|(?:^|\/)(?:fixtures|test-support)\.ts)$/;

const isCode = (relative: string): boolean =>
  CODE_FILE.test(relative) || WORKFLOW_FILE.test(relative);

const isInScope = (relative: string): boolean =>
  HARNESS_ROOTS.some((root) => relative.startsWith(root)) &&
  isCode(relative) &&
  !FIXTURE_DIRECTORY.test(relative);

const isTest = (relative: string): boolean =>
  TEST_DIRECTORY.test(relative) || TEST_FILE.test(relative);

// Wider than `isInScope`: measuring only in-scope old paths would fail a long
// file moved in unchanged from outside the harness as new. A test or fixture
// file name counts only for a file that is still a test, so one turned into
// other harness code starts as new.
export const isRenameSourceFor =
  (relative: string) =>
  (oldPath: string): boolean =>
    isCode(oldPath) && (isTest(relative) || !TEST_FILE.test(oldPath));

const BREACHES = [
  'exempt',
  'growth',
  'max-lines',
  'new-file',
  'stale-exemption',
] as const;

type Breach = (typeof BREACHES)[number];

const lineCountOf = (text: string): number =>
  newlineCount(withoutExemptions(text));

/** Whether `text` holds the marker and is within the limit it exempts from. */
export const isMarkerStale = (text: string): boolean =>
  isMarkedExempt(text) && lineCountOf(text) <= HARNESS_CODE_LINE_BUDGET;

type Growth = {
  baseLines: number | undefined;
  breach: Breach;
  file: string;
  /** Whether the file holds the marker that exempts it from the harness limit. */
  isMarked: boolean;
  lines: number;
};

type Sized = Omit<Growth, 'breach'>;

const hasGrown = ({baseLines, lines}: Sized): boolean =>
  baseLines === undefined || lines > baseLines;

const breachOf = ({baseLines, lines}: Sized): Breach => {
  if (baseLines === undefined) return 'new-file';

  return lines > baseLines * (1 + HARNESS_CODE_GROWTH_FRACTION) ?
      'growth'
    : 'max-lines';
};

/** The breach of one in-scope file, or undefined when the rules pass it. */
const judgeFile = (
  context: RuleContext,
  textAtBase: TextAtBase,
  file: string
): Growth | undefined => {
  const text = readFileSync(path.join(context.rootDirectory, file), 'utf8');
  const lines = lineCountOf(text);
  const isOver = lines > HARNESS_CODE_LINE_BUDGET;
  const isKeptOverLint = file.endsWith('.ts') && isLintExempt(text);
  const isMarked = isMarkedExempt(text);

  if (isMarkerStale(text)) {
    return {
      baseLines: undefined,
      breach: 'stale-exemption',
      file,
      isMarked,
      lines,
    };
  }

  if (!isOver && !isKeptOverLint) return undefined;

  const baseText = textAtBase(file, isRenameSourceFor(file));
  const sized: Sized = {
    baseLines: baseText === undefined ? undefined : lineCountOf(baseText),
    file,
    isMarked,
    lines,
  };

  const isNewlyLintExempt = isKeptOverLint && !isLintExempt(baseText ?? '');

  if (isOver && !isMarked && hasGrown(sized)) {
    const breach = breachOf(sized);

    // A test file gets its split issue only from `exempt`.
    return {
      ...sized,
      breach: breach === 'max-lines' && isKeptOverLint ? 'exempt' : breach,
    };
  }

  const isNewlyExempt =
    (isMarked && !isMarkedExempt(baseText ?? '')) || isNewlyLintExempt;

  return isNewlyExempt || ((isMarked || isKeptOverLint) && hasGrown(sized)) ?
      {...sized, breach: 'exempt'}
    : undefined;
};

/**
 * Each in-scope tracked file a rule reports. Empty without a base: a file's
 * size alone says nothing about the change.
 */
const findOffenders = (context: RuleContext): Growth[] => {
  const {allTrackedPaths, textAtBase} = context;

  if (textAtBase === undefined) return [];

  const inScope: readonly string[] = [...allTrackedPaths].filter(isInScope);

  return inScope
    .toSorted(compareBytes)
    .map((file) => judgeFile(context, textAtBase, file))
    .filter((growth) => growth !== undefined);
};

// Every rule reads the same set, and finding it reads every in-scope file and
// the base's copy of each candidate, so it is found once per run.
const offendersByContext = new WeakMap<RuleContext, Growth[]>();

const offendersOf = (context: RuleContext): Growth[] => {
  const cached = offendersByContext.get(context);

  if (cached !== undefined) return cached;

  const offenders = findOffenders(context);

  offendersByContext.set(context, offenders);

  return offenders;
};

const GROWTH_PERCENT = Math.round(HARNESS_CODE_GROWTH_FRACTION * 100);

/** Which files a set of rules judges, and how their findings name them. */
type Subject = {
  isSubject: (relative: string) => boolean;
  noun: string;
  /** What follows the split advice on a file that only warns. */
  trackingNote: string;
};

const SPLIT = `Split it along its seams to ${HARNESS_CODE_LINE_BUDGET} lines or fewer.`;

type BreachRule = {
  /** What the rule matches, after the noun it judges. */
  detection: string;
  messageOf: (growth: Growth, noun: string) => string;
  remediationOf: (subject: Subject) => string;
  severity: RuleDefinition['severity'];
};

const BREACH_RULES: Record<Breach, BreachRule> = {
  exempt: {
    detection: `whose exemption comment lets it stay over ${HARNESS_CODE_LINE_BUDGET} lines, or over ESLint's own max-lines, until it is split, and that is new, newly exempt or longer since the base`,
    messageOf: ({isMarked, lines}, noun) =>
      isMarked ?
        `The file is ${lines} lines, over the ${HARNESS_CODE_LINE_BUDGET} line limit for a ${noun}, and a comment exempts it until it is split.`
      : lines > HARNESS_CODE_LINE_BUDGET ?
        `The file is ${lines} lines, over the ${HARNESS_CODE_LINE_BUDGET} line limit for a ${noun} and over ESLint's max-lines limit, and a comment exempts it from ESLint's until it is split.`
        // `.gaia/scripts/harness-split-issues.sh` knows this case by its opening words.
      : `The file is over ESLint's max-lines limit, and a comment exempts it until it is split.`,
    remediationOf: () =>
      'Split it along its seams to within the limit, and remove the exemption comment in the same change.',
    severity: 'warning',
  },
  growth: {
    detection: `that ends over ${HARNESS_CODE_LINE_BUDGET} lines after growing by more than ${GROWTH_PERCENT}% of its size at the base`,
    messageOf: ({baseLines, lines}, noun) =>
      `The file grew from ${baseLines} to ${lines} lines, more than the ${GROWTH_PERCENT}% one change may add to a ${noun} that ends over ${HARNESS_CODE_LINE_BUDGET} lines.`,
    remediationOf: () =>
      'Put the new code in a new file, or split this one first.',
    severity: 'error',
  },
  'max-lines': {
    detection: `over ${HARNESS_CODE_LINE_BUDGET} lines that grew since the base by at most ${GROWTH_PERCENT}%`,
    messageOf: ({baseLines, lines}, noun) =>
      `The file is ${lines} lines (${baseLines} at the base), over the ${HARNESS_CODE_LINE_BUDGET} line limit for a ${noun}.`,
    remediationOf: ({trackingNote}) => `${SPLIT}${trackingNote}`,
    severity: 'warning',
  },
  'new-file': {
    detection: `over ${HARNESS_CODE_LINE_BUDGET} lines that is new since the base`,
    messageOf: ({lines}, noun) =>
      `The new file is ${lines} lines, over the ${HARNESS_CODE_LINE_BUDGET} line limit for a ${noun}.`,
    remediationOf: () => SPLIT,
    severity: 'error',
  },
  'stale-exemption': {
    detection: `whose comment exempts it from the ${HARNESS_CODE_LINE_BUDGET} line limit while it is within that limit`,
    messageOf: ({lines}) =>
      `The file is ${lines} lines, within the ${HARNESS_CODE_LINE_BUDGET} line limit, and still holds the comment that exempts it.`,
    remediationOf: () => 'Remove the exemption comment.',
    severity: 'warning',
  },
};

/** Runs only where the maintainer marker is tracked. */
const checkBreach =
  (breach: Breach, subject: Subject) =>
  (context: RuleContext): RawFinding[] => {
    if (!context.allTrackedPaths.has(MAINTAINER_MARKER_PATH)) return [];

    const {messageOf, remediationOf} = BREACH_RULES[breach];

    return offendersOf(context)
      .filter(
        (growth) => subject.isSubject(growth.file) && growth.breach === breach
      )
      .map((growth) => ({
        file: growth.file,
        line: 1,
        message: messageOf(growth, subject.noun),
        remediation: remediationOf(subject),
      }));
  };

const rulesFor = (prefix: string, subject: Subject): RuleDefinition[] =>
  BREACHES.map((breach) => ({
    appliesTo: ['all'],
    category: 'authoring',
    check: checkBreach(breach, subject),
    detection: `GAIA's own repository only, given --base: a ${subject.noun} ${BREACH_RULES[breach].detection}.`,
    ruleId: `${prefix}.${breach}`,
    severity: BREACH_RULES[breach].severity,
  }));

/**
 * Test files have rule ids of their own because
 * `.gaia/scripts/harness-split-issues.sh` files a split issue for a file that
 * `authoring.harness.max-lines` or `authoring.harness.growth` names, and for a
 * test file only when it is exempt: `exempt` has an id of its own in both sets
 * so that script can select it.
 */
export const LINE_LIMIT_RULES: readonly RuleDefinition[] = [
  ...rulesFor('authoring.harness', {
    isSubject: (relative) => !isTest(relative),
    noun: 'harness code file',
    trackingNote:
      ' Once the change is on main, its split issue is filed or updated.',
  }),
  ...rulesFor('authoring.harness.tests', {
    isSubject: isTest,
    noun: 'harness test file',
    trackingNote: '',
  }),
];
