import picomatch from 'picomatch';
/**
 * The review: one read-only `/code-review` call over a commit range, with the
 * brief, the severity request and every checklist whose globs the range
 * touches appended, and its findings added to the audit's state.
 */
import {realpathSync} from 'node:fs';
import path from 'node:path';
import {splitFrontmatter} from '../fitness/markdown.js';
import {AuditStop, readPrompt} from './model.js';
import type {ReviewScope} from './review-scope.js';
import {markRunSecurity, runSecuritySet} from './run-security.js';
import {markSecuritySeen} from './security-seen.js';
import type {Finding, FlowContext, Severity} from './state.js';
import {logEvent, severities} from './state.js';
import {callStep, git, parseArray, stringOrEmpty} from './step-helpers.js';
import {DELTA_PROMPT} from './tier.js';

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
  const {briefFile, hasRequirements} = context;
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
    readPrompt(context, 'review', {}).trim(),
    ...(scope === undefined ?
      []
    : [
        readPrompt(context, DELTA_PROMPT, {
          CONTEXT_FILE: scope.contextFile,
          PRIOR_FINDINGS_FILE: scope.priorFindingsFile,
        }).trim(),
      ]),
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

const namedSeverity = (value: unknown): Severity | undefined =>
  severities.find(
    (tier) =>
      typeof value === 'string' && tier.toLowerCase() === value.toLowerCase()
  );

const readSeverity = (value: unknown): Severity =>
  namedSeverity(value) ?? 'Major';

// The path resolved and, when it exists, its real path: a root with a
// trailing slash, or a checkout reached through a symlink, is otherwise
// missed and the next root matches.
const spellings = (file: string): string[] => {
  const normal = path.resolve(file);

  try {
    return [normal, realpathSync(file)];
  } catch {
    return [normal];
  }
};

// A reviewer may cite a file by its absolute path, under the audited
// worktree or under the main checkout, and the fix verifier refuses an
// absolute path. The worktree root is tried first: it sits inside the main
// checkout, so the other order would leave `.claude/worktrees/<name>/` on.
const repoRelative = ({mainRoot, root}: FlowContext, file: string): string => {
  if (!path.isAbsolute(file)) return file;

  const candidates = spellings(file);

  for (const checkout of [root, mainRoot]) {
    for (const prefix of spellings(checkout)) {
      const inside = candidates.find((candidate) =>
        candidate.startsWith(`${prefix}/`)
      );

      if (inside !== undefined) return inside.slice(prefix.length + 1);
    }
  }

  return file;
};

/** What a re-report did to the finding this run already holds under its id. */
type ReReport = {
  /** The re-report names a file the original does not, and flags it. */
  isElsewhere: boolean;
  original: Finding;
};

/**
 * Takes `entry` into the finding this run already holds under the id a scoped
 * review echoes from its prior findings; undefined when it holds none. It
 * reopens a re-reported fixed finding, since its fix did not hold; any other
 * keeps its outcome. A security flag or a higher severity on the re-report
 * carries over, and neither is ever taken back; an unknown severity, or any
 * on a finding the challenger downgraded, is ignored.
 */
const absorbReReport = (
  context: FlowContext,
  entry: Record<string, unknown>
): ReReport | undefined => {
  const original = context.state.findings.find(
    (finding) => finding.id === entry.id
  );

  if (original === undefined) return undefined;

  if (original.outcome === 'fixed') {
    original.outcome = 'open';
    original.notes.push('re-reported after its fix');
  }

  const severity = namedSeverity(entry.severity);

  if (
    severity !== undefined &&
    original.challenger !== 'downgrade' &&
    severities.indexOf(severity) < severities.indexOf(original.severity)
  ) {
    original.severity = severity;
  }

  if (entry.security !== true) {
    return {isElsewhere: false, original};
  }

  original.isFlaggedSecurity = true;
  const file = repoRelative(context, stringOrEmpty(entry.file));

  return {isElsewhere: file !== '' && file !== original.file, original};
};

/**
 * Adds a reviewer's raw findings to the audit's state as open findings and
 * returns the ones it added. A re-report by id adds none unless it flags
 * security in another file, which the security set has to cover. An unknown
 * severity reads as Major so it is challenged. Every stage adds through here,
 * so each applies this run's security set.
 */
export const addFindings = (
  context: FlowContext,
  source: string,
  raw: readonly unknown[]
): Finding[] => {
  const {findings} = context.state;
  // The commit the finding's `line` counts in, since a later fix shifts lines.
  const head = git(context, 'rev-parse', 'HEAD');
  const sha = head.stdout.trim();
  const raisedAt = head.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : '';
  let count = findings.filter((finding) => finding.source === source).length;
  const reFlagged: Finding[] = [];
  const added = raw
    .filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    )
    .filter((entry) => {
      const reReport = absorbReReport(context, entry);

      if (reReport === undefined) return true;

      if (entry.security === true) reFlagged.push(reReport.original);

      return reReport.isElsewhere;
    })
    .map((entry): Finding => {
      count += 1;

      return {
        category: stringOrEmpty(entry.category) || 'defect',
        failureScenario: stringOrEmpty(entry.failure_scenario),
        file: repoRelative(context, stringOrEmpty(entry.file)),
        id: `${source}#${count}`,
        isFlaggedSecurity: entry.security === true,
        isSecurity: entry.security === true,
        line: Number.isInteger(entry.line) ? (entry.line as number) : undefined,
        notes: [],
        outcome: 'open',
        ...(raisedAt === '' ? {} : {raisedAt}),
        severity: readSeverity(entry.severity),
        source,
        summary: stringOrEmpty(entry.summary),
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

  return added;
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

      logEvent(context, {
        bySeverity: Object.fromEntries(
          severities.map((tier) => [
            tier,
            findings.filter((finding) => finding.severity === tier).length,
          ])
        ),
        findings: findings.length,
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
