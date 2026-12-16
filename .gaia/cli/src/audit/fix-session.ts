/**
 * One fix's working state and the tree and verifier operations the fix steps
 * share: git over the audited root, the fixer's result file, and the verifier
 * run from its pinned copy.
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import {continueFixer} from './fix-fixer.js';
import type {Writer} from './fix-writer.js';
import {runBoundedAsync} from './gate.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {git, isRecord, stringOrEmpty} from './step-helpers.js';

/** The verifier's kinds that mean a test or an assertion was lost. */
const lostTestKinds = ['assertion-removed', 'test-deleted'] as const;

const lostTestNotes = {
  'assertion-removed': 'it removed a test assertion',
  'test-deleted': 'it deleted a test',
} satisfies Record<(typeof lostTestKinds)[number], string>;

export type FixerEntry = {
  changedPaths: string[];
  disposition: string;
  findingClass: string;
  protectedPath: string;
  reason: string;
  /** Unchanged files the fixer says carry the same defect. */
  siblings: string[];
  /** Files outside the budget holding a line the repair left stale. */
  staleReferences: string[];
};

export type FixerResult = {
  changedPaths: string[];
  entries: FixerEntry[];
  revertedPaths: string[];
  securityBehaviors: SecurityBehavior[];
};

export type FixSession = {
  /** Fixer calls so far; the verifier's `--attempt` must equal it. */
  attempts: number;
  baselineFile: string;
  baselineSha: string;
  context: FlowContext;
  dispositionsFile: string;
  dispositionsSha: string;
  /** The findings whose fixes a drop took out, and the paths it put back to HEAD. */
  dropped?: {
    findings: Finding[];
    paths: string[];
    /** The undeclared untracked files a drop deleted. */
    stray: string[];
  };
  /** The round's opening prompt, sent again while no session exists. */
  fixerPrompt: string;
  /** The fixer's session id, for its continuations. */
  fixerSession: string | undefined;
  /** `<auditFolder>/fix-<round>`: the driver's own files for this fix. */
  folder: string;
  /** Whether the fixer's first result declared security behaviors: a drop then resets the round. */
  hasSecurityWork?: boolean;
  hasUsedVerifierRetry: boolean;
  heldOut: Finding[];
  /** The files the fixer's neighbours listing holds a line in, each with the literals those lines name. */
  listedFiles?: ReadonlyMap<string, readonly string[]>;
  /** The release manifest drift the round opened with; undefined when the check gave no report or did not run. */
  manifestBaseline?: ReadonlySet<string>;
  /** Files a restore removed because its tree never held them: no longer the fix's to stage. */
  removedPaths?: Set<string>;
  /** The gate steps repaired so far, across this fix's gate and its rerun after a drop. */
  repairedSteps: Set<string>;
  /** In a scratch folder: the fixer may not write under `.gaia/local`. */
  resultFile: string;
  round: number;
  scratch: string;
  /** The security writer's test files still in the tree. */
  securityPaths: string[];
  verifierScript: string;
  /** Per written test file: its writer and the tree before it ran. */
  writers: Map<string, {snapshot: string; writer: Writer}>;
};

export type SecurityBehavior = {behavior: string; kind: string};

const VERIFIER_TIMEOUT_SECONDS = 600;

/** The tracked files that differ from HEAD; undefined when git cannot list them. */
export const listTrackedChanges = (
  context: FlowContext
): string[] | undefined => {
  // NUL-separated, for the reason `listUntrackedPaths` gives.
  const diff = git(
    context,
    ...gitZArgs('diff', ['--name-only', '--no-renames', 'HEAD'])
  );

  return diff.exitCode === 0 ? splitZStream(diff.stdout) : undefined;
};

export const trackedChanges = (context: FlowContext): string[] =>
  listTrackedChanges(context) ?? [];

/** The untracked files; undefined when git cannot list them. */
export const listUntrackedPaths = (
  context: FlowContext
): string[] | undefined => {
  // NUL-separated: git quotes a non-ASCII path in its line output, and a quoted
  // path matches nothing it is compared with.
  const listed = git(
    context,
    ...gitZArgs('ls-files', ['--others', '--exclude-standard'])
  );

  return listed.exitCode === 0 ? splitZStream(listed.stdout) : undefined;
};

export const untrackedPaths = (context: FlowContext): string[] =>
  listUntrackedPaths(context) ?? [];

export const resetTree = (context: FlowContext): void => {
  git(context, 'reset', '-q', '--hard', 'HEAD');
  git(context, 'clean', '-fdq');
};

/**
 * Copies the real index to `indexFile` and stages the working tree in the
 * copy, only `paths` when given; no ref and no real index changes. Returns
 * git's error output on failure.
 */
export const stageIndexCopy = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  indexFile: string,
  paths?: readonly string[]
): {isStaged: boolean; stderr: string} => {
  const realIndex = context.effects.run('git', [
    '-C',
    context.root,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'index',
  ]);

  if (realIndex.exitCode !== 0) {
    return {isStaged: false, stderr: realIndex.stderr};
  }

  const copied = context.effects.run('cp', [
    realIndex.stdout.trim(),
    indexFile,
  ]);

  if (copied.exitCode !== 0) return {isStaged: false, stderr: copied.stderr};

  if (paths?.length === 0) return {isStaged: true, stderr: ''};

  const added = context.effects.run(
    'git',
    ['-C', context.root, 'add', '-A', ...(paths ? ['--', ...paths] : [])],
    {env: {...process.env, GIT_INDEX_FILE: indexFile}}
  );

  return {isStaged: added.exitCode === 0, stderr: added.stderr};
};

/**
 * The tree id of the working content now, written through a copy of the
 * index so no ref and no real index changes.
 */
export const workingTreeId = (session: FixSession, name: string): string => {
  const indexFile = path.join(session.folder, `index-${name}`);
  const staged = stageIndexCopy(session.context, indexFile);
  const written = session.context.effects.run(
    'git',
    ['-C', session.context.root, 'write-tree'],
    {env: {...process.env, GIT_INDEX_FILE: indexFile}}
  );

  if (!staged.isStaged || written.exitCode !== 0) {
    throw new Error(
      `could not snapshot the working tree: ${staged.stderr}${written.stderr}`.trim()
    );
  }

  return written.stdout.trim();
};

/**
 * Puts `file` back as it was in `tree`, or removes it when `tree` lacks it. A
 * failure abandons the fix: the edit left behind would commit with it.
 */
export const restoreFromTree = (
  session: FixSession,
  tree: string,
  file: string
): void => {
  const isHeld =
    git(session.context, 'cat-file', '-e', `${tree}:${file}`).exitCode === 0;
  const restored =
    isHeld ?
      git(
        session.context,
        'restore',
        `--source=${tree}`,
        '--worktree',
        '--',
        file
      )
    : session.context.effects.run('rm', [
        '-f',
        '--',
        path.join(session.context.root, file),
      ]);

  if (restored.exitCode !== 0) {
    throw new FixAbandoned(
      `revert: ${file} was not restored: ${restored.stderr.trim().slice(-300)}`,
      'an edit to revert could not be restored'
    );
  }

  if (!isHeld) {
    session.removedPaths ??= new Set();
    session.removedPaths.add(file);
  }
};

export const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

export const readJson = (session: FixSession, file: string): unknown => {
  try {
    return JSON.parse(session.context.effects.readFile(file) ?? '');
  } catch {
    return undefined;
  }
};

const strings = (value: unknown): string[] =>
  Array.isArray(value) ?
    value.filter((item): item is string => typeof item === 'string')
  : [];

/** The fixer's result file, read leniently; undefined when it is unreadable. */
export const readResult = (session: FixSession): FixerResult | undefined => {
  const raw = readJson(session, session.resultFile);

  if (!isRecord(raw)) return undefined;

  return {
    changedPaths: strings(raw.changed_paths),
    entries: (Array.isArray(raw.results) ? raw.results : [])
      .filter(isRecord)
      .map((entry) => ({
        changedPaths: strings(entry.changed_paths),
        disposition: stringOrEmpty(entry.disposition),
        findingClass: stringOrEmpty(entry.finding_class),
        protectedPath: stringOrEmpty(entry.protected_path),
        reason: stringOrEmpty(entry.reason),
        siblings: strings(entry.siblings),
        staleReferences: strings(entry.stale_references),
      })),
    revertedPaths: strings(raw.reverted_paths),
    securityBehaviors: (Array.isArray(raw.security_behaviors) ?
      raw.security_behaviors
    : []
    )
      .filter(isRecord)
      .map((entry) => ({
        behavior: stringOrEmpty(entry.behavior),
        kind: stringOrEmpty(entry.kind),
      }))
      .filter((entry) => entry.behavior !== ''),
  };
};

/** Every path the fixer declared, plus the security writer's tests. */
export const declaredPaths = (session: FixSession): string[] => {
  const result = readResult(session);

  return [
    ...new Set([
      ...(result?.changedPaths ?? []),
      ...(result?.revertedPaths ?? []),
      ...(result?.entries.flatMap((entry) => entry.changedPaths) ?? []),
      ...session.securityPaths,
    ]),
  ].filter(
    (file) =>
      session.removedPaths?.has(file) !== true ||
      // A later repair or writer can create a removed file again.
      session.context.effects.readFile(
        path.join(session.context.root, file)
      ) !== undefined
  );
};

/**
 * Runs the pinned verifier's check on the fixer's latest result. A refusal
 * that lost a test or an assertion is recorded for the comment.
 */
const verify = async (
  session: FixSession,
  extraDeclared: readonly string[]
): Promise<{errors: string[]; isPassing: boolean}> => {
  const raw = readJson(session, session.resultFile);

  if (!isRecord(raw)) {
    return {
      errors: ['missing-result: the fixer wrote no result file'],
      isPassing: false,
    };
  }

  session.context.effects.writeFile(
    session.resultFile,
    `${JSON.stringify({...raw, attempt: session.attempts, round: session.round})}\n`
  );

  const out = path.join(session.folder, `verifier-${session.attempts}.json`);
  const args = [
    session.verifierScript,
    'check',
    '--root',
    session.context.root,
    '--round',
    String(session.round),
    '--attempt',
    String(session.attempts),
    '--dispositions',
    session.dispositionsFile,
    '--dispositions-sha',
    session.dispositionsSha,
    '--baseline',
    session.baselineFile,
    '--baseline-sha',
    session.baselineSha,
    '--result',
    session.resultFile,
    '--out',
    out,
  ];

  if (extraDeclared.length > 0) {
    const extraFile = path.join(
      session.folder,
      `extra-${session.attempts}.paths`
    );

    session.context.effects.writeFile(
      extraFile,
      `${extraDeclared.join('\n')}\n`
    );
    args.push('--extra-declared', extraFile);
  }

  const check = await timeStage(session.context, 'Fix verifier', async () =>
    runBoundedAsync(session.context, VERIFIER_TIMEOUT_SECONDS, [
      'bash',
      ...args,
    ])
  );
  const report = readJson(session, out);
  const errors = (
    isRecord(report) && Array.isArray(report.errors) ?
      report.errors
    : [])
    .filter(isRecord)
    .map(
      (error) => `${stringOrEmpty(error.kind)}: ${stringOrEmpty(error.detail)}`
    );

  if (check.exitCode !== 0 && errors.length === 0) {
    errors.push(
      `verifier exit ${check.exitCode}: ${check.stderr.trim().slice(-300)}`
    );
  }

  // The detail names the test, which can be a diverted finding's. The retry
  // can pass, so the note says an attempt was refused, not the round.
  for (const kind of lostTestKinds) {
    const note = `A fix attempt in round ${session.round} was refused: ${lostTestNotes[kind]}.`;

    if (
      errors.some((error) => error.startsWith(`${kind}:`)) &&
      !session.context.state.tests.includes(note)
    ) {
      session.context.state.tests.push(note);
    }
  }

  logEvent(session.context, {
    attempt: session.attempts,
    errors: errors.slice(0, 5).join(' | '),
    isPassing: check.exitCode === 0,
    kind: 'verify',
    round: session.round,
  });

  return {errors, isPassing: check.exitCode === 0};
};

/**
 * Verifies, giving the fixer its one verifier continuation per fix on a
 * refusal, with `dropped` naming any fixes a drop reverted; a refusal past it
 * abandons the fix.
 */
export const verifyWithRetry = async (
  session: FixSession,
  extraDeclared: readonly string[],
  dropped = ''
): Promise<void> => {
  let verdict = await verify(session, extraDeclared);

  if (verdict.isPassing) return;

  if (!session.hasUsedVerifierRetry) {
    session.hasUsedVerifierRetry = true;
    await continueFixer(session, 'fixer-verifier', {
      DROPPED: dropped,
      ERRORS: verdict.errors.join('\n'),
    });
    verdict = await verify(session, extraDeclared);

    if (verdict.isPassing) return;
  }

  throw new FixAbandoned(
    `verifier: ${verdict.errors.slice(0, 3).join('; ')}`,
    'the fix verifier refused it'
  );
};
