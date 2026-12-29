/**
 * One fix round through `runFix` on a real repository, with the model calls,
 * the fix verifier and the gate's other steps scripted.
 */
import {mkdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import type {Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {MANIFEST} from '../fix-companions.js';
import {runFix} from '../fix.js';
import {lintStep} from '../gate.js';
import type {AuditState, Finding} from '../state.js';
import {emptyAuditState} from '../state.js';
import {fakeEffects, ok, protectionAnswer} from './fake-effects.js';
import type {ScriptedCall} from './fix-world.js';
import {finding, flowContext, scriptedCalls} from './fix-world.js';
import {git, makeRepository, repair} from './gate-manifest-repo.js';

const CHECKOUT = path.resolve(import.meta.dirname, '../../../../..');

// The checkout's own prompts and scripts, beside instructions of the tree's
// own. The driver searches the whole tree for instruction files, and in the
// checkout that search would read every ignored file too.
const makeMachinery = (scratch: string): string => {
  const machinery = path.join(scratch, 'machinery');

  mkdirSync(machinery);
  symlinkSync(path.join(CHECKOUT, '.gaia'), path.join(machinery, '.gaia'));
  writeFileSync(path.join(machinery, 'CLAUDE.md'), '# Project\n');

  return machinery;
};

const SPLIT_PROMPT = 'maintainer-fixer-line-limit.md';

const valueAfter = (argv: readonly string[], flag: string): string =>
  argv[argv.indexOf(flag) + 1] ?? '';

type VerifierError = {detail: string; kind: string};

// The fix verifier: its baseline, and a verdict with the given errors.
const answerVerifier = (
  argv: readonly string[],
  errors: readonly VerifierError[]
): ProcessResult => {
  const isBaseline = argv.includes('baseline');

  // A writer's check passes no `--out`.
  if (argv.includes('--out')) {
    writeFileSync(
      valueAfter(argv, '--out'),
      isBaseline ? '{"schema":1}' : JSON.stringify({errors})
    );
  }

  return isBaseline || errors.length === 0 ?
      ok()
    : {
        exitCode: 1,
        stderr: errors.map(({detail, kind}) => `${kind}: ${detail}\n`).join(''),
        stdout: '',
      };
};

/** What the scripted parts of a round answer; each defaults to passing. */
export type RoundAnswers = {
  /** The text of the run's maintainer-approved wording file. */
  approved?: string;
  /** The harness round's exit and output, read at each gate run. */
  harness?: (root: string) => ProcessResult;
  /** Whether a run given `protectedPaths` stays attended. */
  isAttended?: boolean;
  /** Whether the round takes the Minors the pull request wrote; by default it records each. */
  isAuthoredMinorTaken?: boolean;
  /** Whether the protected set cannot be read. */
  isProtectedSetUnread?: boolean;
  /** Whether the machinery copy predates the line-limit split prompt. */
  isSplitPromptMissing?: boolean;
  /** Findings the round fixes besides the target. */
  others?: readonly Finding[];
  /** What `pnpm` answers, by its arguments and stdin: the gate's lint step and the driver's own read of the CLI's lint. */
  pnpm?: (
    root: string,
    args: readonly string[],
    input: string | undefined
  ) => ProcessResult;
  /** The paths the run's protected set holds; given, the run is unattended unless `isAttended`. */
  protectedPaths?: readonly string[];
  /** The text read as `.gaia/release-exclude`. */
  releaseExclude?: string;
  /** What differs from a plain Major in the finding the round fixes. */
  target?: Partial<Finding>;
  /** Signal paths; given, the run is a default audit whose specialist signal did not fire. */
  unofferedPaths?: readonly string[];
  /** The errors the fix verifier reports, read at each of its checks from the tree and the check's arguments. */
  verifierErrors?: (
    root: string,
    argv: readonly string[]
  ) => readonly VerifierError[];
};

/**
 * The real effects, but for what these tests do not prove: the fix verifier,
 * every gate step but the release manifest's, the push, the machinery's
 * protected-set and enforcement lookups, the text of `.gaia/release-exclude`
 * when `releaseExclude` is given, and the split prompt, which
 * `isSplitPromptMissing` hides. Git and the CLI bundle run for real.
 */
const partlyRealEffects = (
  root: string,
  {
    harness = () => ok(),
    isProtectedSetUnread = false,
    isSplitPromptMissing = false,
    pnpm = () => ok(),
    protectedPaths = [],
    releaseExclude,
    unofferedPaths = [],
    verifierErrors = () => [],
  }: RoundAnswers
): Effects => ({
  ...realEffects,
  readFile: (file) => {
    if (isSplitPromptMissing && file.endsWith(SPLIT_PROMPT)) return undefined;

    return (
        releaseExclude !== undefined &&
          file === path.join(root, '.gaia/release-exclude')
      ) ?
        releaseExclude
      : realEffects.readFile(file);
  },
  run: (command, args, options) => {
    if (isSplitPromptMissing && command === 'ls') {
      const listed = realEffects.run(command, args, options);

      return {...listed, stdout: listed.stdout.replace(SPLIT_PROMPT, '')};
    }

    if (command === 'bash' && args[2] === 'confirm-protected-path') {
      if (isProtectedSetUnread) return {exitCode: 2, stderr: '', stdout: ''};

      return protectionAnswer(args, protectedPaths);
    }

    if (command === 'bash' && args[2] === 'enforcement-paths') {
      return ok(unofferedPaths.join('\n'));
    }

    return realEffects.run(command, args, options);
  },
  runAsync: async (command, args, options) => {
    const argv = [command, ...args];

    if (String(argv[1]).endsWith('audit-fix-verify.sh')) {
      return answerVerifier(argv, verifierErrors(root, argv));
    }

    if (command === 'git' && args.includes('push')) return ok();

    if (command === 'bash' && args[0] === '.gaia/tests/verify-harness.sh') {
      return harness(root);
    }

    // The lint step answers as `pnpm lint` does.
    if (command === 'bash' && args[0] === lintStep.args[0]) {
      return pnpm(root, ['lint', ...args.slice(1)], undefined);
    }

    if (command === 'pnpm') return pnpm(root, args, options?.input);

    return command === '.gaia/cli/gaia' ? ok() : (
        realEffects.runAsync(command, args, options)
      );
  },
});

const resultFileOf = (prompt: string): string =>
  /Write your result as JSON with the Write tool to (\S+?):/.exec(
    prompt
  )?.[1] ??
  /then rewrite (\S+\.json)/i.exec(prompt)?.[1] ??
  '';

export const writeResult = (
  prompt: string,
  changed: string[],
  {
    entries = [],
    ids = ['review#1'],
    securityBehaviors = [],
    splitBlocked,
  }: {
    /** More entries, written as they are. */
    entries?: readonly Record<string, unknown>[];
    /** The findings whose entries each claim every changed path. */
    ids?: readonly string[];
    securityBehaviors?: readonly {behavior: string; kind: string}[];
    splitBlocked?: string;
  } = {}
): void => {
  writeFileSync(
    resultFileOf(prompt),
    JSON.stringify({
      changed_paths: changed,
      results: [
        ...ids.map((id) => ({
          changed_paths: changed,
          disposition: 'fixed',
          finding_class: `defect/${id}`,
        })),
        ...entries,
      ],
      reverted_paths: [],
      schema: 1,
      security_behaviors: securityBehaviors,
      split_blocked: splitBlocked,
    })
  );
};

/**
 * A fixer call that answers the failed release manifest step for the `shipped`
 * file, undefined for a deletion, then declares `changed` and the manifest.
 */
export const answersManifest =
  (
    root: string,
    shipped: string | undefined,
    changed: string[]
  ): ScriptedCall =>
  (spec) => {
    const log = /The log is (\S+?);/.exec(spec.prompt)?.[1] ?? '';

    repair(root, readFileSync(log, 'utf8'), shipped);
    writeResult(spec.prompt, [...changed, MANIFEST]);

    return undefined;
  };

// The state of a default audit whose specialist signal, read at `signalHead`,
// did not fire.
const unfiredSignal = (signalHead: string): Partial<AuditState> => ({
  route: 'default',
  signalHead,
  specialistAuditSignal: {
    findingCounts: {critical: 0, major: 0, security: 0},
    firedPaths: [],
    isFired: false,
    reasons: [],
  },
});

/** One fix round on a finding on `file` in a fresh repository under `scratch`, its fixer calls scripted by `steps`. */
export const fixRound = async (
  scratch: string,
  file: string,
  {steps, ...answers}: RoundAnswers & {steps: (root: string) => ScriptedCall[]}
) => {
  const root = makeRepository(scratch);
  const auditFolder = path.join(scratch, 'audit');
  const temporaryRoot = path.join(scratch, 'tmp');

  mkdirSync(auditFolder, {recursive: true});
  mkdirSync(temporaryRoot, {recursive: true});

  const approvedFile = path.join(auditFolder, 'approved.md');

  writeFileSync(approvedFile, answers.approved ?? '');

  // First, since it can commit what the run starts on.
  const {call, specs} = scriptedCalls(steps(root));
  const before = git(root, 'rev-parse', 'HEAD').trim();
  const context = flowContext(fakeEffects(), call, {
    approvedFile,
    auditFolder,
    base: before,
    branch: 'main',
    briefFile: path.join(auditFolder, 'brief.md'),
    effects: partlyRealEffects(root, answers),
    isMaintainerRepo: true,
    ...(answers.isAuthoredMinorTaken === true && {
      isUnacceptedAuthored: () => true,
    }),
    isUnattendedAutonomy:
      answers.protectedPaths !== undefined && answers.isAttended !== true,
    machineryRoot: makeMachinery(scratch),
    mainRoot: root,
    preAuditHead: before,
    root,
    runFolder: path.join(scratch, 'run'),
    state: {
      ...emptyAuditState(),
      isCiCollected: true,
      ...(answers.unofferedPaths && unfiredSignal(before)),
    },
    temporaryRoot,
  });
  const target = finding({file, line: 1, ...answers.target});
  const outcome = await runFix(context, 'round-1', [
    target,
    ...(answers.others ?? []),
  ]);

  // The log of the fix tier's `run`th pass.
  const gateLog = (run: number): string =>
    readFileSync(path.join(auditFolder, `gate-fix-1-${run}.log`), 'utf8');

  /** What the run's events of `kind` say in `field`. */
  const eventField = (kind: string, field: string): unknown[] =>
    readFileSync(path.join(auditFolder, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((event) => event.kind === kind)
      .map((event) => event[field]);

  return {
    auditFolder,
    before,
    eventField,
    gateLog,
    notes: context.state.tests,
    outcome,
    root,
    specs,
    state: context.state,
    target,
  };
};

export const committedFiles = (root: string, before: string): string[] =>
  git(root, 'diff', '--name-only', `${before}..HEAD`).trim().split('\n');
