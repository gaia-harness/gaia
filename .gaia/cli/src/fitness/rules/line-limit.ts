import {readFileSync} from 'node:fs';
import path from 'node:path';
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

// Wider than `isInScope`: measuring only in-scope old paths would let a file
// moved in from outside the harness come back larger as new. A test or fixture
// file name counts only for a file that is still a test, so one turned into
// other harness code starts as new.
const isRenameSourceFor =
  (relative: string) =>
  (oldPath: string): boolean =>
    isCode(oldPath) && (isTest(relative) || !TEST_FILE.test(oldPath));

const lineCountOf = (context: RuleContext, relative: string): number =>
  newlineCount(
    readFileSync(path.join(context.rootDirectory, relative), 'utf8')
  );

type Growth = {baseLines: number | undefined; file: string; lines: number};

/**
 * Each in-scope tracked file over the budget that is new since the base or
 * grew since it. Empty without a base: a file's size alone says nothing about
 * the change.
 */
const findGrownOffenders = (context: RuleContext): Growth[] => {
  const {allTrackedPaths, textAtBase} = context;

  if (textAtBase === undefined) return [];

  const inScope: readonly string[] = [...allTrackedPaths].filter(isInScope);
  const grown: Growth[] = [];

  for (const file of inScope.toSorted(compareBytes)) {
    const lines = lineCountOf(context, file);

    if (lines > HARNESS_CODE_LINE_BUDGET) {
      const baseText = textAtBase(file, isRenameSourceFor(file));
      const baseLines =
        baseText === undefined ? undefined : newlineCount(baseText);

      if (baseLines === undefined || lines > baseLines) {
        grown.push({baseLines, file, lines});
      }
    }
  }

  return grown;
};

// Every rule reads the same set, and finding it reads every in-scope file and
// the base's copy of each one over the budget, so it is found once per run.
const grownByContext = new WeakMap<RuleContext, Growth[]>();

const grownOffenders = (context: RuleContext): Growth[] => {
  const cached = grownByContext.get(context);

  if (cached !== undefined) return cached;

  const grown = findGrownOffenders(context);

  grownByContext.set(context, grown);

  return grown;
};

const GROWTH_PERCENT = Math.round(HARNESS_CODE_GROWTH_FRACTION * 100);

const BREACHES = ['max-lines', 'growth', 'new-file'] as const;

type Breach = (typeof BREACHES)[number];

const breachOf = ({baseLines, lines}: Growth): Breach => {
  if (baseLines === undefined) return 'new-file';

  return lines > baseLines * (1 + HARNESS_CODE_GROWTH_FRACTION) ?
      'growth'
    : 'max-lines';
};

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
    remediationOf: () =>
      `${SPLIT} A new file has no older code to work around.`,
    severity: 'error',
  },
};

/** Runs only where the maintainer marker is tracked. */
const checkBreach =
  (breach: Breach, subject: Subject) =>
  (context: RuleContext): RawFinding[] => {
    if (!context.allTrackedPaths.has(MAINTAINER_MARKER_PATH)) return [];

    const {messageOf, remediationOf} = BREACH_RULES[breach];

    return grownOffenders(context)
      .filter(
        (growth) =>
          subject.isSubject(growth.file) && breachOf(growth) === breach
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
 * `.gaia/scripts/harness-split-issues.sh` files a split issue for a file the
 * other rules name and none for a test file.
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
