/**
 * One fix's working state and the tree operations the fix steps share: git over
 * the audited root and the fixer's result file.
 */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {FixAbandoned} from './fix-abandoned.js';
import type {TooLong} from './fix-length.js';
import type {Writer} from './fix-writer.js';
import {withholdsNames} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {git, isRecord, stringList, stringOrEmpty} from './step-helpers.js';
import {
  listUntrackedPaths,
  moveFilesAside,
  untrackedEdits,
} from './tree-check.js';

/**
 * The files the round's earlier fixes changed, which a finding's repair may be
 * claimed on without committing one; none when the claim would not count.
 */
export type EarlierPathsOf = (finding: Finding) => readonly string[];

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
  /** The findings that have a scope budget (`hasBudget`), read as the fix opens. */
  budgeted: ReadonlySet<Finding>;
  context: FlowContext;
  dispositionsFile: string;
  dispositionsSha: string;
  /** The findings whose fixes a drop took out, and the paths it put back to HEAD. */
  dropped?: {
    findings: Finding[];
    paths: string[];
    /** The undeclared untracked files a drop moved aside. */
    stray: string[];
  };
  /**
   * Asked for the fixer's briefing, and again when its answer is read: a
   * security finding this fix raises in between ends the offer.
   */
  earlierPathsOf: EarlierPathsOf;
  /** The round's opening prompt, sent again while no session exists. */
  fixerPrompt: string;
  /** The fixer's session id, for its continuations. */
  fixerSession: string | undefined;
  /** `<auditFolder>/fix-<round>`: the driver's own files for this fix. */
  folder: string;
  /** Whether the driver exempted a file from a length limit (`fix-exempt.ts`). */
  hasExemptedLength?: boolean;
  /** Whether the fixer's first result declared security behaviors: a drop or an undone fix then resets the round. */
  hasSecurityWork?: boolean;
  hasUsedVerifierRetry: boolean;
  heldOut: Finding[];
  /** Whether the fix opened on authored Minors alone (`isMinorsOnly`). */
  isMinorsOnly: boolean;
  /** Whether a line-limit split was undone. */
  isSplitUndone?: boolean;
  /** Whether the fixer was asked for the one undo after the repairs were spent. */
  isUndoAsked?: boolean;
  /** The files the fixer's neighbours listing holds a line in, each with the literals those lines name. */
  listedFiles?: ReadonlyMap<string, readonly string[]>;
  /** The release manifest drift the round opened with; undefined when the check gave no report or did not run. */
  manifestBaseline?: ReadonlySet<string>;
  /** Files no longer the fix's to stage: its tree never held them, so a restore moved them aside or, when HEAD ignores them, left them, or an earlier fix of the round deleted them. */
  removedPaths?: Set<string>;
  /** The gate steps repaired so far, across this fix's gate and its rerun after a drop. */
  repairedSteps: Set<string>;
  /** In a scratch folder: the fixer may not write under `.gaia/local`. */
  resultFile: string;
  round: number;
  scratch: string;
  /** The security writer's test files still in the tree. */
  securityPaths: string[];
  /** The line-limit splits that stand: the files they made, the over-limit files they were made of, the tree the last one left, and what undoing them puts back. */
  split?: {
    created: Set<string>;
    files: TooLong[];
    restorePoint: SplitRestorePoint;
    tree: string;
  };
  /** Every file a split was tried on, an undone one's included: none is split twice. */
  splitTried?: Set<string>;
  /** The findings the round fixes. */
  targets: readonly Finding[];
  /** The findings whose fix a gate repair undid, which the round's last resort leaves out. */
  undoneIds?: Set<string>;
  verifierScript: string;
  /** Per written test file: its writer and the tree before it ran. */
  writers: Map<string, {sibling: string; snapshot: string; writer: Writer}>;
};

export type SecurityBehavior = {
  behavior: string;
  kind: string;
  /** The route or real-server test the fixer says already forges the same thing. */
  sibling?: {file: string; title: string};
};

/** The fix as it was before its first split that stands. */
export type SplitRestorePoint = {
  hasUsedVerifierRetry: boolean;
  /** The text of the fixer's result file. */
  result: string;
  tree: string;
  undoneIds: readonly string[];
};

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

export const untrackedPaths = (context: FlowContext): string[] =>
  listUntrackedPaths(context) ?? [];

/** Every file the fix changed or made. */
export const changedPaths = (context: FlowContext): string[] => [
  ...trackedChanges(context),
  ...untrackedPaths(context),
];

/** The paths that differ between two trees, a rename as both its names, or git's error output. */
export const listTreeChanges = (
  context: FlowContext,
  before: string,
  after: string
): {error: string} | {paths: string[]} => {
  // NUL-separated, for the reason `listUntrackedPaths` gives.
  const listed = git(
    context,
    ...gitZArgs('diff-tree', [
      '-r',
      '--name-only',
      '--no-renames',
      before,
      after,
    ])
  );

  return listed.exitCode === 0 ?
      {paths: splitZStream(listed.stdout)}
    : {error: listed.stderr.trim().slice(-300)};
};

/**
 * Copies the real index to `indexFile` and stages the working tree in the
 * copy, only `paths`, each read literally, when given; no ref and no real index changes. Returns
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
    [
      '-C',
      context.root,
      '--literal-pathspecs',
      'add',
      '-A',
      ...(paths ? ['--', ...paths] : []),
    ],
    {env: {...process.env, GIT_INDEX_FILE: indexFile}}
  );

  return {isStaged: added.exitCode === 0, stderr: added.stderr};
};

/**
 * The tree id of the working content now, written through a copy of the index
 * (`indexFile`) so no ref and no real index changes, or git's error output.
 */
export const writeWorkingTree = (
  context: FlowContext,
  indexFile: string
): {error: string} | {tree: string} => {
  const staged = stageIndexCopy(context, indexFile);
  const written = context.effects.run(
    'git',
    ['-C', context.root, 'write-tree'],
    {env: {...process.env, GIT_INDEX_FILE: indexFile}}
  );

  return staged.isStaged && written.exitCode === 0 ?
      {tree: written.stdout.trim()}
    : {error: `${staged.stderr}${written.stderr}`};
};

/** `writeWorkingTree` for a step that cannot go on without it. */
export const workingTreeId = (session: FixSession, name: string): string => {
  const written = writeWorkingTree(
    session.context,
    path.join(session.folder, `index-${name}`)
  );

  if ('error' in written) {
    throw new Error(
      `could not snapshot the working tree: ${written.error}`.trim()
    );
  }

  return written.tree;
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

const siblingTest = (
  value: unknown
): NonNullable<SecurityBehavior['sibling']> => {
  const record = isRecord(value) ? value : {};

  return {
    file: stringOrEmpty(record.file),
    title: stringOrEmpty(record.title),
  };
};

/** The fixer's result file, read leniently; undefined when it is unreadable. */
export const readResult = (session: FixSession): FixerResult | undefined => {
  const raw = readJson(session, session.resultFile);

  if (!isRecord(raw)) return undefined;

  const result = {
    changedPaths: stringList(raw.changed_paths),
    entries: (Array.isArray(raw.results) ? raw.results : [])
      .filter(isRecord)
      .map((entry) => ({
        changedPaths: stringList(entry.changed_paths),
        disposition: stringOrEmpty(entry.disposition),
        findingClass: stringOrEmpty(entry.finding_class),
        protectedPath: stringOrEmpty(entry.protected_path),
        reason: stringOrEmpty(entry.reason),
        siblings: stringList(entry.siblings),
        staleReferences: stringList(entry.stale_references),
      })),
    revertedPaths: stringList(raw.reverted_paths),
    securityBehaviors: (Array.isArray(raw.security_behaviors) ?
      raw.security_behaviors
    : []
    )
      .filter(isRecord)
      .map((entry) => ({
        behavior: stringOrEmpty(entry.behavior),
        kind: stringOrEmpty(entry.kind),
        // A sibling in the wrong shape stays, empty, so it logs as rejected.
        ...((entry.sibling_test ?? undefined) !== undefined && {
          sibling: siblingTest(entry.sibling_test),
        }),
      }))
      .filter((entry) => entry.behavior !== ''),
  };

  // Latched for the run: the park reason of a later fix or call still names no unmoved file.
  if (result.securityBehaviors.length > 0) {
    session.context.state.hasSecurityWork = true;
  }

  return result;
};

/** Whether this fix did security work, so its files' names stay out of what is published. */
export const didSecurityWork = (session: FixSession): boolean =>
  session.securityPaths.length > 0 ||
  session.hasSecurityWork === true ||
  // A later repair can declare what the first result, which sets the flag, did not.
  (readResult(session)?.securityBehaviors ?? []).length > 0;

/** Whether the run holds a security finding or any fix of it did security work: a published park reason then names no unmoved file and quotes no refused push. */
export const isSecurityRun = (session: FixSession): boolean =>
  withholdsNames(session.context.state) || didSecurityWork(session);

/**
 * Puts `files` back as they were in `tree`. Those it lacks and each
 * `untrackedEdits` one are moved aside first, since that can stop the run. A
 * failed restore abandons the fix: the edit left behind would commit with it.
 */
export const restoreFromTree = (
  session: FixSession,
  tree: string,
  files: readonly string[]
): void => {
  const {context, removedPaths, round} = session;
  const lacking = files.filter(
    (file) => git(context, 'cat-file', '-e', `${tree}:${file}`).exitCode !== 0
  );

  const present = files.filter((other) => !lacking.includes(other));

  moveFilesAside(context, {
    files: [...lacking, ...untrackedEdits(context, tree, present)],
    isFileNamed: !isSecurityRun(session),
    step: `fix-${round}`,
  });
  session.removedPaths = new Set([...(removedPaths ?? []), ...lacking]);

  for (const file of present) {
    const restored = git(
      context,
      'restore',
      `--source=${tree}`,
      '--worktree',
      '--',
      file
    );

    if (restored.exitCode !== 0) {
      throw new FixAbandoned(
        `revert: ${file} was not restored: ${restored.stderr.trim().slice(-300)}`,
        'an edit to revert could not be restored'
      );
    }
  }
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
      // One the checkout ignores is no such file: `moveFilesAside` left it.
      git(
        session.context,
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '--',
        `:(literal)${file}`
      ).stdout !== ''
  );
};
