/**
 * One fix's working state and the tree, fixer and verifier operations the fix
 * steps share: git over the audited root, the fixer's session and its
 * continuations, and the verifier run from its pinned copy.
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import {runBoundedAsync} from './gate.js';
import type {CallResult} from './model.js';
import {readPrompt} from './model.js';
import type {Finding, FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {
  callStep,
  git,
  gitText,
  isRecord,
  lines,
  stringOrEmpty,
} from './step-helpers.js';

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
  /** The round's opening prompt, sent again while no session exists. */
  fixerPrompt: string;
  /** The fixer's session id, for its continuations. */
  fixerSession: string | undefined;
  /** `<auditFolder>/fix-<round>`: the driver's own files for this fix. */
  folder: string;
  hasUsedVerifierRetry: boolean;
  heldOut: Finding[];
  /** In a scratch folder: the fixer may not write under `.gaia/local`. */
  resultFile: string;
  round: number;
  scratch: string;
  /** The security writer's test files still in the tree. */
  securityPaths: string[];
  verifierScript: string;
  /** Per written test file: its writer's session and the tree before it ran. */
  writers: Map<string, {session: string; snapshot: string}>;
};

export type SecurityBehavior = {behavior: string; kind: string};

const VERIFIER_TIMEOUT_SECONDS = 600;

export const trackedChanges = (context: FlowContext): string[] =>
  lines(git(context, 'diff', '--name-only', '--no-renames', 'HEAD').stdout);

// NUL-separated: git quotes a non-ASCII path in its line output, and a quoted
// path matches nothing it is compared with.
export const untrackedPaths = (context: FlowContext): string[] =>
  splitZStream(
    git(context, ...gitZArgs('ls-files', ['--others', '--exclude-standard']))
      .stdout
  );

export const resetTree = (context: FlowContext): void => {
  git(context, 'reset', '-q', '--hard', 'HEAD');
  git(context, 'clean', '-fdq');
};

/**
 * The tree id of the working content now, written through a copy of the
 * index so no ref and no real index changes.
 */
export const workingTreeId = (session: FixSession, name: string): string => {
  const indexFile = path.join(session.folder, `index-${name}`);
  const realIndex = gitText(
    session.context,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'index'
  );
  const options = {env: {...process.env, GIT_INDEX_FILE: indexFile}};

  session.context.effects.run('cp', [realIndex, indexFile]);

  const added = session.context.effects.run(
    'git',
    ['-C', session.context.root, 'add', '-A'],
    options
  );
  const written = session.context.effects.run(
    'git',
    ['-C', session.context.root, 'write-tree'],
    options
  );

  if (added.exitCode !== 0 || written.exitCode !== 0) {
    throw new Error(
      `could not snapshot the working tree: ${added.stderr}${written.stderr}`.trim()
    );
  }

  return written.stdout.trim();
};

/** Puts `file` back as it was in `tree`, or removes it when `tree` lacks it. */
export const restoreFromTree = (
  session: FixSession,
  tree: string,
  file: string
): void => {
  if (
    git(session.context, 'cat-file', '-e', `${tree}:${file}`).exitCode === 0
  ) {
    git(
      session.context,
      'restore',
      `--source=${tree}`,
      '--worktree',
      '--',
      file
    );
  } else {
    session.context.effects.run('rm', [
      '-f',
      '--',
      path.join(session.context.root, file),
    ]);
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
  ];
};

/**
 * The cost-table name of fixer call `attempt` in fix round `round`: "Fix",
 * "Fix (second pass)", "Fix, round 2".
 */
export const fixerLabel = (round: number, attempt: number): string => {
  const pass =
    attempt === 1 ? ''
    : attempt === 2 ? ' (second pass)'
    : ` (pass ${attempt})`;
  const roundText = round > 1 ? `, round ${round}` : '';

  return `Fix${roundText}${pass}`;
};

/** The fixer's first call, or a continuation of its session. */
export const callFixer = async (
  session: FixSession,
  prompt: string
): Promise<CallResult> => {
  session.attempts += 1;

  const result = await callStep(session.context, {
    kind: 'fixer',
    label: fixerLabel(session.round, session.attempts),
    model: 'sonnet',
    prompt,
    resume: session.fixerSession,
    shape: 'agentWrite',
    step: `fixer-${session.round}-${session.attempts}`,
    tools: 'Read,Edit,Write,Bash,Grep,Glob',
  });

  if (session.fixerSession === undefined && result.record.sessionId !== '') {
    session.fixerSession = result.record.sessionId;
  }

  return result;
};

/**
 * Opens the fixer again with the round's prompt: a call that started no
 * session left nothing to continue.
 */
export const restartFixer = async (
  session: FixSession,
  followUp = ''
): Promise<CallResult> =>
  callFixer(
    session,
    [
      session.fixerPrompt,
      readPrompt(session.context, 'fixer-restart', {}),
      followUp,
    ].join('\n')
  );

/** Sends the fixer one continuation from a prompt file. */
export const continueFixer = async (
  session: FixSession,
  name: string,
  values: Readonly<Record<string, string>>
): Promise<CallResult> => {
  const prompt = readPrompt(session.context, name, {
    RESULT: session.resultFile,
    ...values,
  });

  return session.fixerSession === undefined ?
      restartFixer(session, prompt)
    : callFixer(session, prompt);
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
 * refusal; a refusal past it abandons the fix.
 */
export const verifyWithRetry = async (
  session: FixSession,
  extraDeclared: readonly string[]
): Promise<void> => {
  let verdict = await verify(session, extraDeclared);

  if (verdict.isPassing) return;

  if (!session.hasUsedVerifierRetry) {
    session.hasUsedVerifierRetry = true;
    await continueFixer(session, 'fixer-verifier', {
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
