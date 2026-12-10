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

const readSeverity = (value: unknown): Severity =>
  severities.find(
    (tier) =>
      typeof value === 'string' && tier.toLowerCase() === value.toLowerCase()
  ) ?? 'Major';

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

/**
 * Adds a reviewer's raw findings to the audit's state as open findings and
 * returns them; an unknown severity reads as Major so it is challenged.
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
  const added = raw
    .filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === 'object' && !Array.isArray(entry)
    )
    .map((entry): Finding => {
      count += 1;

      return {
        category: stringOrEmpty(entry.category) || 'defect',
        failureScenario: stringOrEmpty(entry.failure_scenario),
        file: repoRelative(context, stringOrEmpty(entry.file)),
        id: `${source}#${count}`,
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

  return added;
};

// The files of the security findings a scoped review is handed: every one but
// the refuted, as `fixReviewFindings` hands them, and the unpublished ones an
// earlier record carried. The model's own `security` echo is not trusted to
// keep a re-reported one unpublished, so any finding in such a file is marked
// security: over-marking keeps a finding local, which is the safe direction.
const handedSecurityFiles = (context: FlowContext): Set<string> => {
  const {findings, tier} = context.state;
  const carried =
    tier === undefined || tier.tier === 'full' ? [] : tier.priorFindings;

  return new Set(
    [
      ...findings.filter(
        (finding) => finding.isSecurity && finding.outcome !== 'refuted'
      ),
      ...carried.filter((finding) => finding.unpublished === true),
    ].map((finding) => finding.file)
  );
};

const markSecurity = (
  findings: Finding[],
  securityFiles: ReadonlySet<string>
): Finding[] => {
  for (const finding of findings) {
    if (!finding.isSecurity && securityFiles.has(finding.file)) {
      finding.isSecurity = true;
      finding.isSecurityByFile = true;
    }
  }

  return findings;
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
  const securityFiles =
    scope === undefined ? new Set<string>() : handedSecurityFiles(context);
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
      const findings = markSecurity(
        addFindings(context, step, raw),
        securityFiles
      );

      context.state.isReviewed = true;
      context.state.isFixUnreviewed = false;
      context.state.unreadFixIds = [];

      const head = git(context, 'rev-parse', 'HEAD');
      const sha = head.stdout.trim();

      if (head.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha)) {
        context.state.reviewedHead = sha;
      }

      logEvent(context, {
        bySeverity: Object.fromEntries(
          severities.map((tier) => [
            tier,
            findings.filter((finding) => finding.severity === tier).length,
          ])
        ),
        findings: findings.length,
        isScoped: scope !== undefined,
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
