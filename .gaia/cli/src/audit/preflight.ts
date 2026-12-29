import {z} from 'zod';
/**
 * What must hold before an audit starts:
 * the running bundle the main checkout's own, then a clean tree on a branch
 * and the PR open at the local head. Then the base, the audit folder, that
 * bundle the default branch's committed one (fetching that branch), and the
 * trusted machinery copied from the base; then, read from that copy, a
 * same-repo PR, a recent enough claude, a valid path-classes file or none (default
 * audit only) and required checks that can be read on the head. Their results
 * refuse only a run an accepted park would end: every one must have passed.
 * Before those checks, a pull request whose runs keep parking on findings waits
 * for a person's word (`stop-rule.ts`).
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import {isRecorderChanged} from './accept-recorder.js';
import {acceptedPark, didParkRunEveryStage} from './accept.js';
import type {CiSpan} from './ci-checks.js';
import {readStartChecks} from './ci-start.js';
import type {StartChecks} from './ci-start.js';
import type {Effects} from './effects.js';
import {runBounded} from './gate.js';
import type {MachineryResult} from './machinery.js';
import {defaultBranchRefs, materializeMachinery} from './machinery.js';
import {CLAUDE_VERSION_FLOOR, isVersionAtLeast} from './model.js';
import {signalFileProblem} from './signal.js';
import {GH_TIMEOUT_SECONDS, parseJson} from './step-helpers.js';
import {stopMessage} from './stop-rule.js';

export type AuditOptions = {
  /** The PR's base branch; defaults to its `baseRefName`. */
  baseBranch?: string;
  /** The real path of the running bundle. */
  driver: string;
  /** `--after-stop`: a person said to go on after the stop of `stop-rule.ts`. */
  isAfterStop?: boolean;
  /** `--keep-temp`: leave the run's temp root on disk, for debugging. */
  isKeepTemp: boolean;
  /** `--progress`: print each stage to stderr. */
  isProgress: boolean;
  /** `--specialist`: the specialist audit, not the default one. */
  isSpecialist: boolean;
  /** `--wording`: also run the separate wording check, off by default. */
  isWordingAsked?: boolean;
  /** The real path of the main checkout's own bundle; empty when it has none. */
  mainDriver: string;
  mainRoot: string;
  pr: number;
  /**
   * The main bundle as the merge gate names it, its folder's real path plus
   * `gaia`, so a symlinked bundle file still matches. Absent, `driver` is
   * recorded.
   */
  recordedDriver?: string;
  root: string;
};

export type Preflight = {
  auditFolder: string;
  /** The merge base the audit reviews from. */
  base: string;
  branch: string;
  /** When CI ran on that head, if GitHub says. */
  ciBefore?: CiSpan[];
  /** Only a person's word started this run, so the count of parked runs starts again from it. */
  isAfterStop: boolean;
  /**
   * An accepted park ends this run, so every required check was held to have
   * passed. The flow ends on an accept only then: one recorded after this read
   * has had no such check.
   */
  isEndedByAccept: boolean;
  /** The trusted machinery copy taken from the merge base (machinery.ts). */
  machineryRoot: string;
  /** The head when the audit started. */
  preAuditHead: string;
  /** The pull request's GraphQL id. */
  pullRequestId: string;
  runFolder: string;
};

export type PreflightResult =
  | {
      /** The stop of `stop-rule.ts`, not a condition the caller can fix. */
      isStopped?: true;
      message: string;
      ok: false;
    }
  | {ok: true; value: Preflight};

const pullRequestSchema = z.object({
  baseRefName: z.string(),
  headRefOid: z.string(),
  id: z.string(),
  state: z.string(),
});

const refuse = (message: string): PreflightResult => ({message, ok: false});

const git = (effects: Effects, root: string, args: readonly string[]): string =>
  effects.run('git', ['-C', root, ...args]).stdout.trim();

const checkClaudeVersion = (effects: Effects): string | undefined => {
  const version = effects.run('claude', ['--version']).stdout.trim();

  return isVersionAtLeast(version, CLAUDE_VERSION_FLOOR) ? undefined : (
      `claude ${version || 'is missing'}; the audit needs ${CLAUDE_VERSION_FLOOR} or later`
    );
};

// `gaia_pr_is_cross_repository`: 0 a fork, 1 same-repo, 2 gh could not say.
// Anything but a same-repo answer refuses.
const isSameRepository = (
  effects: Effects,
  {machineryRoot, root}: {machineryRoot: string; root: string},
  pr: number
): boolean =>
  effects.run(
    'bash',
    [
      '-c',
      '. "$1" && gaia_pr_is_cross_repository "$2"',
      'cross-repo',
      path.join(machineryRoot, '.claude/hooks/lib/cross-repo-refusal.sh'),
      String(pr),
    ],
    {cwd: root}
  ).exitCode === 1;

// Read from the main checkout, never the audited tree: the trusted machinery
// copy does not exist yet, and the key names the folder the audit writes to,
// so a key that leaves the runs folder is refused.
const normalizedBranch = (
  effects: Effects,
  mainRoot: string,
  branch: string
): string => {
  const key = effects
    .run('bash', [
      '-c',
      '. "$1" && gaia_branch_normalize "$2"',
      'branch-normalize',
      path.join(mainRoot, '.gaia/scripts/branch-name-lib.sh'),
      branch,
    ])
    .stdout.trim();

  return key.startsWith('/') || key.split('/').includes('..') ? '' : key;
};

// A stalled network or a credential prompt would hang the preflight; git's
// transport runs as a grandchild, so only a group stop bounds it.
const fetchBranch = (
  effects: Effects,
  root: string,
  branch: string
): ProcessResult =>
  runBounded({effects, root}, GH_TIMEOUT_SECONDS, [
    'git',
    '-C',
    root,
    'fetch',
    '--no-tags',
    'origin',
    branch,
  ]);

/** The branch's run folder in the main checkout; undefined when it has no key. */
export const runFolderOf = (
  effects: Effects,
  mainRoot: string,
  branch: string
): string | undefined => {
  const key = normalizedBranch(effects, mainRoot, branch);

  return key === '' ? undefined : path.join(mainRoot, '.gaia/local/runs', key);
};

/** HEAD's merge base with the pull request's base branch, fetched first; undefined when there is none. */
export const pullRequestMergeBase = (
  effects: Effects,
  root: string,
  baseBranch: string
): string | undefined => {
  fetchBranch(effects, root, baseBranch);

  const mergeBase = effects.run('git', [
    '-C',
    root,
    'merge-base',
    `origin/${baseBranch}`,
    'HEAD',
  ]);

  return mergeBase.exitCode === 0 ? mergeBase.stdout.trim() : undefined;
};

const BUNDLE_PATH = '.gaia/cli/gaia';

// The path check alone trusts whatever file sits in the main checkout: a
// branch's bundle copied over it, or the branch checked out there. So its
// content must be the default branch's committed one. Refs are read here
// rather than through the main checkout's scripts, which that branch could
// have changed too.
const driverContentProblem = (
  effects: Effects,
  {driver, mainRoot}: Pick<AuditOptions, 'driver' | 'mainRoot'>
): string | undefined => {
  const candidates = defaultBranchRefs(effects, mainRoot);
  const running = git(effects, mainRoot, ['hash-object', '--', driver]);

  let fetchFailure = '';

  for (const ref of candidates) {
    const fetched = fetchBranch(effects, mainRoot, ref.slice('origin/'.length));

    if (fetched.exitCode !== 0) {
      fetchFailure = ` (git fetch of ${ref} failed, so that ref may be stale)`;
    }

    const committed = git(effects, mainRoot, [
      'rev-parse',
      '--verify',
      '--quiet',
      `${ref}:${BUNDLE_PATH}`,
    ]);

    if (committed !== '') {
      return committed === running ? undefined : (
          `the main checkout's ${BUNDLE_PATH} is not the one committed on ${ref}; check out and pull the default branch there, then run the audit again${fetchFailure}`
        );
    }
  }

  return `cannot read ${BUNDLE_PATH} on ${candidates.join(' or ')} to check the running driver against it${fetchFailure}`;
};

// The driver check's fetch of the default branch comes first, so the threat
// model page the machinery copy takes from that branch's merge base is not stale.
const checkedMachinery = (
  effects: Effects,
  options: AuditOptions,
  input: {auditFolder: string; base: string; root: string}
): MachineryResult => {
  const driverProblem = driverContentProblem(effects, options);

  return driverProblem === undefined ?
      materializeMachinery(effects, input)
    : {message: driverProblem, ok: false};
};

const checkStart = (
  effects: Effects,
  {isSpecialist, pr, root}: AuditOptions,
  {
    head,
    isEndedByAccept,
    machineryRoot,
  }: {head: string; isEndedByAccept: boolean; machineryRoot: string}
): StartChecks => {
  // Only the default audit's specialist-audit signal needs a valid file; a
  // specialist audit's tier planning falls back to the full tier without one.
  const problem =
    checkClaudeVersion(effects) ??
    (isSpecialist ? undefined : signalFileProblem(effects, machineryRoot));

  return problem === undefined ?
      readStartChecks({effects, machineryRoot, pr, root}, head, {
        isEveryRowRequired: isEndedByAccept,
      })
    : {problem};
};

// Whether a person's accepts end this run, and why it waits for their word when
// it does. An accept is that word already.
const checkAccepts = (
  effects: Effects,
  {mainRoot, pr, root}: AuditOptions,
  {base, head}: {base: string; head: string}
): {isEndedByAccept: boolean; stop: string | undefined} => {
  const accept = {base, effects, mainRoot, pr};
  // The recorder diff comes last: git runs only when an accept could end the run.
  const isAccepted =
    acceptedPark(accept, head) !== undefined &&
    !isRecorderChanged({base, effects, root}, head);

  return {
    // An accepted park with `isEveryStageRun` set ends this run with no CI wait,
    // and it may have parked without one, so every required check must already
    // have passed.
    isEndedByAccept: isAccepted && didParkRunEveryStage(accept),
    stop: isAccepted ? undefined : stopMessage({effects, mainRoot}, pr),
  };
};

const checkPreflight = (
  effects: Effects,
  options: AuditOptions
): PreflightResult => {
  const {isAfterStop = false, mainRoot, pr, root} = options;

  if (git(effects, root, ['status', '--porcelain', '--untracked-files=no'])) {
    return refuse('commit or discard tracked changes first');
  }

  const branch = git(effects, root, ['branch', '--show-current']);

  if (branch === '') return refuse('HEAD is detached; check out the PR branch');

  const view = effects.run(
    'gh',
    ['pr', 'view', String(pr), '--json', 'baseRefName,headRefOid,id,state'],
    {cwd: root}
  );
  const parsed = pullRequestSchema.safeParse(
    view.exitCode === 0 ? parseJson(view.stdout) : undefined
  );

  if (!parsed.success) return refuse(`cannot read PR ${pr} with gh`);
  if (parsed.data.state !== 'OPEN') return refuse(`PR ${pr} is not open`);

  const head = git(effects, root, ['rev-parse', 'HEAD']);

  if (head !== parsed.data.headRefOid) {
    return refuse(
      `local HEAD ${head.slice(0, 9)} is not PR ${pr}'s head ${parsed.data.headRefOid.slice(0, 9)}; push or pull first`
    );
  }

  // The base picks the merge base the trusted machinery is copied from, so
  // it is always the pull request's own.
  if (
    options.baseBranch !== undefined &&
    options.baseBranch !== parsed.data.baseRefName
  ) {
    return refuse(
      `--base ${options.baseBranch} is not PR ${pr}'s base ${parsed.data.baseRefName}`
    );
  }

  const baseBranch = parsed.data.baseRefName;

  const base = pullRequestMergeBase(effects, root, baseBranch);

  if (base === undefined) {
    return refuse(`no merge base with origin/${baseBranch}`);
  }

  const runFolder = runFolderOf(effects, mainRoot, branch);

  if (runFolder === undefined) {
    return refuse(`cannot normalize branch ${branch}`);
  }

  const auditFolder = path.join(
    runFolder,
    'audit',
    effects.now().toISOString().replaceAll(':', '-')
  );

  effects.mkdir(auditFolder);

  const machinery = checkedMachinery(effects, options, {
    auditFolder,
    base,
    root,
  });

  if (!machinery.ok) return refuse(machinery.message);

  const {machineryRoot} = machinery;

  if (!isSameRepository(effects, {machineryRoot, root}, pr)) {
    return refuse(
      `PR ${pr} is from a fork, or gh could not say; GAIA never audits a fork PR locally`
    );
  }

  const {isEndedByAccept, stop} = checkAccepts(effects, options, {base, head});

  if (stop !== undefined && !isAfterStop) {
    return {isStopped: true, message: stop, ok: false};
  }

  const {ciBefore, problem} = checkStart(effects, options, {
    head,
    isEndedByAccept,
    machineryRoot,
  });

  if (problem !== undefined) return refuse(problem);

  return {
    ok: true,
    value: {
      auditFolder,
      base,
      branch,
      ciBefore,
      isAfterStop: stop !== undefined,
      isEndedByAccept,
      machineryRoot,
      preAuditHead: head,
      pullRequestId: parsed.data.id,
      runFolder,
    },
  };
};

export const runPreflight = (
  effects: Effects,
  options: AuditOptions
): PreflightResult => {
  const {driver, mainDriver} = options;

  // The merge gate trusts a record only from the main checkout's own driver;
  // a branch's changed driver, run from its worktree, could audit differently.
  return mainDriver !== '' && driver === mainDriver ?
      checkPreflight(effects, options)
    : refuse(
        `run the main checkout's own driver, ${mainDriver || '<main checkout>/.gaia/cli/gaia'}, not ${driver}`
      );
};
