import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {resolveCommit} from './base-text.js';
import {APPLICABILITY, isDirectory} from './check-applicability.js';
import {parseArguments} from './check-arguments.js';
import {
  buildFinding,
  LINTED_OWNERSHIPS,
  partitionFindings,
} from './check-findings.js';
import {defaultRoot} from './cli-args.js';
import {
  applySuppressions,
  canonicalRuleIds,
  CONFIG_PARSE_RULE_ID,
  CONFIG_PLACEHOLDER,
  loadSuppressionSource,
} from './config.js';
import {createRuleContext} from './context.js';
import {discoverFiles, hasPathScopeIn} from './discover.js';
import {gradeFromCounts, overallGrade} from './grade.js';
import {compareBytes, splitFrontmatter} from './markdown.js';
import {projectModelFromSettings, resolveModel} from './model.js';
import {classifyOwnership, effectiveOwnership} from './ownership.js';
import {RULE_CATALOG} from './rules/index.js';
import {redactDeep} from './secrets.js';
import type {
  Category,
  CheckReport,
  Finding,
  Grade,
  ProjectFile,
  RuleDefinition,
  Severity,
} from './types.js';
import {CATEGORIES} from './types.js';

export type RunCheckOptions = {
  /** A commit the rules that compare against a base read from. */
  base?: string;
  catalog?: readonly RuleDefinition[];
  configPath?: string;
  /** Tests only: where the ownership classifier seam is read. */
  env?: Readonly<Record<string, string | undefined>>;
  only?: readonly string[];
  root: string;
  scope: 'adopter' | 'all';
};

const SEVERITY_RANK: Readonly<Record<Severity, number>> = {
  error: 3,
  info: 1,
  warning: 2,
};

const compareFindings = (a: Finding, b: Finding): number =>
  compareBytes(a.file, b.file) ||
  a.line - b.line ||
  compareBytes(a.rule_id, b.rule_id);

/** True when `selector` names `ruleId` exactly or as a dotted prefix. */
export const matchesSelector = (selector: string, ruleId: string): boolean =>
  ruleId === selector || ruleId.startsWith(`${selector}.`);

const ruleMatches = (rule: RuleDefinition, selector: string): boolean =>
  [rule.ruleId, ...(rule.aliases ?? [])].some((id) =>
    matchesSelector(selector, id)
  );

/** Runs the catalog over `root` and returns the report; throws only when the run cannot complete. */
export const runCheck = (options: RunCheckOptions): CheckReport => {
  const root = path.resolve(options.root);

  if (!isDirectory(root)) throw new Error('the root is not a directory');

  const catalog = options.catalog ?? RULE_CATALOG;
  const only = options.only ?? [];
  const selected =
    only.length === 0 ?
      catalog
    : catalog.filter((rule) =>
        only.some((selector) => ruleMatches(rule, selector))
      );
  const parseRuleSelected =
    only.length === 0 ||
    only.some((selector) => matchesSelector(selector, CONFIG_PARSE_RULE_ID));

  const discovery = discoverFiles(root);
  const ownershipByPath = classifyOwnership({
    env: options.env,
    paths: discovery.files.map((file) => file.path),
    root,
  });

  const rootSettings = discovery.files.find(
    (file) => file.path === '.claude/settings.json'
  );
  const projectModel = projectModelFromSettings(rootSettings?.text);

  const projectFiles: ProjectFile[] = discovery.files.map((file) => {
    const ownership = effectiveOwnership(
      ownershipByPath.get(file.path) ?? 'unknown',
      file.kinds
    );
    const frontmatter = splitFrontmatter(file.text);

    return {
      kinds: file.kinds,
      lines: file.text.split('\n').length - 1,
      model: resolveModel(frontmatter.data.model, projectModel),
      ownership,
      path: file.path,
      pathScoped: file.kinds.includes('rule') && hasPathScopeIn(frontmatter),
      text: file.text,
      words: (file.text.match(/\S+/g) ?? []).length,
    };
  });

  const ownershipOf = new Map(
    projectFiles.map((file) => [file.path, file.ownership] as const)
  );
  const linted = projectFiles.filter((file) =>
    LINTED_OWNERSHIPS.has(file.ownership)
  );

  const knownRules =
    catalog === RULE_CATALOG ? catalog : [...RULE_CATALOG, ...catalog];
  const canonical = canonicalRuleIds(knownRules);
  const {context, runWithBatchedIgnores} = createRuleContext({
    allTrackedPaths: discovery.allTrackedPaths,
    ...(options.base === undefined ?
      {}
    : {base: resolveCommit(root, options.base)}),
    files: linted,
    inGit: discovery.inGit,
    knownRuleIds: new Set(canonical.keys()),
    projectModel,
    root,
  });

  const rawFindings: Finding[] = [];

  for (const rule of selected) {
    for (const raw of runWithBatchedIgnores(() => rule.check(context))) {
      rawFindings.push(
        buildFinding(rule, raw, ownershipOf.get(raw.file) ?? 'unknown')
      );
    }
  }

  const source = loadSuppressionSource({
    configPath: options.configPath,
    discovered: context.fitnessConfig,
    root,
  });

  if (source.loadError !== undefined && parseRuleSelected) {
    rawFindings.push(
      buildFinding(
        {
          category: 'settings',
          ruleId: CONFIG_PARSE_RULE_ID,
          severity: 'error',
        },
        {
          file: CONFIG_PLACEHOLDER,
          line: 0,
          message: `The --config file cannot be used: ${source.loadError}. None of its suppressions apply.`,
          remediation:
            'Pass a readable JSON object with "version": 1 and an "ignore" list, or drop --config.',
        },
        'unknown'
      )
    );
  }

  const {graded, upstream} = partitionFindings(rawFindings, options.scope);
  const {kept: findings, suppressed} = applySuppressions(
    graded,
    source.entries,
    canonical
  );

  const structuralIds = new Set(
    knownRules
      .filter((rule) => rule.structural === true)
      .map((rule) => rule.ruleId)
  );
  const selectedCategories = new Set<Category>(
    selected.map((rule) => rule.category)
  );

  if (parseRuleSelected) selectedCategories.add('settings');

  const categories = CATEGORIES.map((name) => {
    const ofCategory = findings.filter((finding) => finding.category === name);
    const applicable =
      (only.length === 0 || selectedCategories.has(name)) &&
      (ofCategory.length > 0 || APPLICABILITY[name](context));
    const grade: Grade =
      applicable ?
        gradeFromCounts({
          errors: ofCategory.filter((finding) => finding.severity === 'error')
            .length,
          infos: ofCategory.filter((finding) => finding.severity === 'info')
            .length,
          structural: ofCategory.some((finding) =>
            structuralIds.has(finding.rule_id)
          ),
          warnings: ofCategory.filter(
            (finding) => finding.severity === 'warning'
          ).length,
        })
      : 'n/a';

    // eslint-disable-next-line perfectionist/sort-objects -- the printed key order is part of the report contract
    return {name, grade};
  });

  return {
    /* eslint-disable perfectionist/sort-objects -- the printed key order is part of the report contract */
    scope: options.scope,
    categories,
    overall: overallGrade(categories.map((category) => category.grade)),
    findings: findings.toSorted(compareFindings),
    upstream: upstream.toSorted(compareFindings),
    suppressed: suppressed.toSorted(compareFindings),
    inventory: projectFiles
      .map((file) => ({
        path: file.path,
        kinds: file.kinds,
        words: file.words,
        lines: file.lines,
        model: file.model,
        ownership: file.ownership,
        path_scoped: file.pathScoped,
      }))
      .toSorted((a, b) => compareBytes(a.path, b.path)),
    /* eslint-enable perfectionist/sort-objects */
  };
};

/** Exit 1 when a finding reaches `failOn`, or a warning-or-worse matches an `--enforce` selector. */
export const exitCodeFor = (
  report: CheckReport,
  failOn: Severity,
  enforce: readonly string[]
): number => {
  const failing = report.findings.some(
    (finding) =>
      SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[failOn] ||
      (SEVERITY_RANK[finding.severity] >= SEVERITY_RANK.warning &&
        enforce.some((selector) => matchesSelector(selector, finding.rule_id)))
  );

  return failing ? 1 : EXIT_CODES.OK;
};

const usageError = (message: string): number => {
  structuredError({
    code: 'invalid_arguments',
    message,
    subcommand: 'fitness check',
  });

  return EXIT_CODES.INVALID_ARGUMENTS;
};

/** `gaia fitness check`: prints one report and exits per the findings. */
export const run = (args: readonly string[]): number => {
  const parsed = parseArguments(args);

  if (!parsed.ok) return usageError(parsed.message);

  const {base, configPath, enforce, failOn, only, root, scope} = parsed.options;

  for (const selector of [...enforce, ...only]) {
    if (!RULE_CATALOG.some((rule) => ruleMatches(rule, selector))) {
      return usageError(`${selector} matches no rule id or alias`);
    }
  }

  const resolvedRoot = path.resolve(root ?? defaultRoot());

  try {
    const report = runCheck({
      base,
      configPath,
      only,
      root: resolvedRoot,
      scope,
    });

    process.stdout.write(`${JSON.stringify(redactDeep(report), null, 2)}\n`);

    return exitCodeFor(report, failOn, enforce);
  } catch (error: unknown) {
    structuredError({
      code: 'could_not_run',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'fitness check',
    });

    return EXIT_CODES.COULD_NOT_RUN;
  }
};
