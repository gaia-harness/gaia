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

const CODE_FILE = /\.(?:bash|cjs|js|mjs|sh|ts)$/;

const WORKFLOW_FILE = /^\.github\/(?:actions|workflows)\/.+\.ya?ml$/;

const TEST_DIRECTORY =
  /(?:^|\/)(?:__snapshots__|__tests__|fixtures|test|test-fixtures|tests)\//;

const TEST_FILE =
  /(?:\.test\.ts|[.-]fixtures?\.ts|(?:^|\/)(?:fixtures|test-support)\.ts)$/;

const isInScope = (relative: string): boolean =>
  HARNESS_ROOTS.some((root) => relative.startsWith(root)) &&
  (CODE_FILE.test(relative) || WORKFLOW_FILE.test(relative)) &&
  !TEST_DIRECTORY.test(relative) &&
  !TEST_FILE.test(relative);

// Wider than `isInScope`: measuring only in-scope old paths would let a file
// moved to a test directory or outside the harness come back larger as new. A
// test or fixture file name stays excluded, so such a file taken into the
// harness starts as new.
const isRenameSource = (oldPath: string): boolean =>
  (CODE_FILE.test(oldPath) || WORKFLOW_FILE.test(oldPath)) &&
  !TEST_FILE.test(oldPath);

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
      const baseText = textAtBase(file, isRenameSource);
      const baseLines =
        baseText === undefined ? undefined : newlineCount(baseText);

      if (baseLines === undefined || lines > baseLines) {
        grown.push({baseLines, file, lines});
      }
    }
  }

  return grown;
};

// Both rules read the same set, and finding it reads every in-scope file and
// the base's copy of each one over the budget, so it is found once per run.
const grownByContext = new WeakMap<RuleContext, Growth[]>();

const grownOffenders = (context: RuleContext): Growth[] => {
  const cached = grownByContext.get(context);

  if (cached !== undefined) return cached;

  const grown = findGrownOffenders(context);

  grownByContext.set(context, grown);

  return grown;
};

// A new file has no size to grow from, so it only warns.
const isPastGrowthLimit = ({baseLines, lines}: Growth): boolean =>
  baseLines !== undefined &&
  lines > baseLines * (1 + HARNESS_CODE_GROWTH_FRACTION);

const GROWTH_PERCENT = Math.round(HARNESS_CODE_GROWTH_FRACTION * 100);

/** Runs `check` only where the maintainer marker is tracked. */
const maintainerOnly =
  (check: (context: RuleContext) => RawFinding[]) =>
  (context: RuleContext): RawFinding[] =>
    context.allTrackedPaths.has(MAINTAINER_MARKER_PATH) ? check(context) : [];

const checkMaxLines = (context: RuleContext): RawFinding[] =>
  grownOffenders(context)
    .filter((growth) => !isPastGrowthLimit(growth))
    .map(({baseLines, file, lines}) => {
      const since =
        baseLines === undefined ? 'new' : `${baseLines} at the base`;

      return {
        file,
        line: 1,
        message: `The file is ${lines} lines (${since}), over the ${HARNESS_CODE_LINE_BUDGET} line limit for harness code.`,
        remediation: `Split it along its seams to ${HARNESS_CODE_LINE_BUDGET} lines or fewer. Once the change is on main, its split issue is filed or updated.`,
      };
    });

const checkGrowth = (context: RuleContext): RawFinding[] =>
  grownOffenders(context)
    .filter((growth) => isPastGrowthLimit(growth))
    .map(({baseLines, file, lines}) => ({
      file,
      line: 1,
      message: `The file grew from ${baseLines} to ${lines} lines, more than the ${GROWTH_PERCENT}% one change may add to a harness file that ends over ${HARNESS_CODE_LINE_BUDGET} lines.`,
      remediation: 'Put the new code in a new file, or split this one first.',
    }));

export const LINE_LIMIT_RULES: readonly RuleDefinition[] = [
  {
    appliesTo: ['all'],
    category: 'authoring',
    check: maintainerOnly(checkMaxLines),
    detection: `GAIA's own repository only, given --base: a harness code file over ${HARNESS_CODE_LINE_BUDGET} lines that is new since the base, or grew by at most ${GROWTH_PERCENT}%.`,
    ruleId: 'authoring.harness.max-lines',
    severity: 'warning',
  },
  {
    appliesTo: ['all'],
    category: 'authoring',
    check: maintainerOnly(checkGrowth),
    detection: `GAIA's own repository only, given --base: a harness code file that ends over ${HARNESS_CODE_LINE_BUDGET} lines after growing by more than ${GROWTH_PERCENT}% of its size at the base.`,
    ruleId: 'authoring.harness.growth',
    severity: 'error',
  },
];
