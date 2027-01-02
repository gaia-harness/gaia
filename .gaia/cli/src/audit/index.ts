/**
 * `gaia audit run --pr <n> [--root <abs worktree>] [--base <branch>]
 * [--specialist] [--wording] [--after-stop] [--progress] [--keep-temp]`: the pre-merge audit
 * as one command, the default audit unless `--specialist`; `--progress` prints
 * each stage to stderr; `--keep-temp` keeps the run's temp root. The run's first
 * stderr line is its estimated cost and time. Once a flow runs, the last stdout
 * line is `audit <verdict> head <sha>`; after a default audit that read the
 * specialist-audit signal, the line before it is
 * `specialist audit offered: <reasons>` or `specialist audit not offered`.
 *
 * Exit: 0 clean, 3 parked, 4 interrupted, 2 usage or a refused preflight, 1
 * driver or publish failure, 5 not started because the pull request's runs keep
 * parking on findings (`stop-rule.ts`). A driver failure is still
 * published, as a park whose reason starts `driver error:`, except a record
 * folder that cannot be written, which stops the run with nothing published.
 * A failed publish prints `audit publish-failed head <sha>`: the PR may carry
 * no verdict, or a clean status on a PR `gh pr ready` failed to take out of
 * draft.
 */
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {structuredError} from '../stderr.js';
import {resolveMainWorktreeRoot} from '../util/main-root.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {
  parseAuditArguments,
  parseExemptArguments,
  parseRunsArguments,
  parseSpecialistQuestionArguments,
} from './arguments.js';
import {auditFlow} from './audit-flow.js';
import {auditInRoot} from './audit-in-root.js';
import type {Effects} from './effects.js';
import {realEffects, withTemporaryRoot} from './effects.js';
import {runExempt} from './exempt.js';
import {runGatePaths} from './gate-paths.js';
import type {AuditOptions} from './preflight.js';
import {runPreflight} from './preflight.js';
import {EXIT} from './run-stop.js';
import {runsLines} from './run-tally.js';
import type {AuditFlow} from './session.js';
import {runSpecialistQuestion} from './specialist-question.js';
import {mktempDirectory, waitForHookScripts} from './step-helpers.js';

export type {AuditFlow} from './session.js';

const USAGE =
  'usage: gaia audit run --pr <n> [--root <abs worktree>] [--base <branch>] [--specialist] [--wording] [--after-stop] [--progress] [--keep-temp]\n       gaia audit gate-paths < <changed paths>\n       gaia audit specialist-question --pr <n> [--root <abs worktree>] [--answer yes|no]\n       gaia audit runs --pr <n> [--root <abs worktree>]\n       gaia audit exempt --root <abs worktree> --base <commit> --head <commit>\n';

/** Runs preflight, then the audit in its own temp root; PR-facing output happens only under this call. */
export const runAudit = async (
  effects: Effects,
  options: AuditOptions,
  flow: AuditFlow
): Promise<number> => {
  const checked = runPreflight(effects, options);

  if (!checked.ok) {
    const [word, exitCode] =
      checked.isStopped === true ?
        (['stopped', EXIT.stopped] as const)
      : (['refused', EXIT.refused] as const);

    process.stderr.write(`gaia audit: ${word}: ${checked.message}\n`);

    return exitCode;
  }

  const preflight = checked.value;
  // With no listener, SIGINT or SIGTERM exits Node without running the
  // `finally` below. The flow's own listener covers only the flow; this no-op
  // one swallows a signal outside it, from here until `runAudit` returns.
  const releaseSignals = effects.onSignal(() => {});
  // The run's own temp root, outside `.gaia/local`, which some scripts refuse;
  // every process the run starts between making and removing it gets it as
  // `TMPDIR`.
  const temporaryRoot = mktempDirectory(
    effects,
    path.join(tmpdir(), 'gaia-audit.XXXXXXXX')
  );

  if (temporaryRoot === undefined) {
    process.stderr.write('gaia audit: refused: could not make a temp root\n');
    releaseSignals();

    return EXIT.refused;
  }

  const rooted = withTemporaryRoot(effects, temporaryRoot);

  try {
    return await auditInRoot(rooted, {
      flow,
      options,
      preflight,
      temporaryRoot,
    });
  } finally {
    // Every child has settled by now, but its hooks' background scripts may
    // still be using the root; one still running when the wait gives up keeps
    // it, since removing it would fail that script mid-write.
    const stillRunning =
      options.isKeepTemp ?
        []
      : await waitForHookScripts(rooted, {
          machineryRoot: preflight.machineryRoot,
          mainRoot: options.mainRoot,
          temporaryRoot,
        });

    if (stillRunning.length > 0) {
      process.stderr.write(
        `gaia audit: kept temp root ${temporaryRoot}: hook scripts still running:\n${stillRunning
          .map((line) => `  ${line}\n`)
          .join('')}`
      );
    } else if (options.isKeepTemp) {
      process.stderr.write(`gaia audit: kept temp root ${temporaryRoot}\n`);
    } else if (effects.run('rm', ['-rf', temporaryRoot]).exitCode !== 0) {
      process.stderr.write(
        `gaia audit: could not remove temp root ${temporaryRoot}\n`
      );
    }

    releaseSignals();
  }
};

// Symlinks resolved, so one file reached by two paths compares equal.
const realPathOrEmpty = (file: string): string => {
  try {
    return realpathSync(file);
  } catch {
    return '';
  }
};

const refuseArguments = (message: string): number => {
  structuredError({code: 'invalid_arguments', message});
  process.stderr.write(USAGE);

  return EXIT.refused;
};

// Resolve `--root` to its checkout's top level: `--root "$PWD"` typed from a
// subdirectory names that directory, and later steps join repo-relative paths
// to the root or strip it as a prefix.
const resolveRoots = (
  given: string
): undefined | {mainRoot: string; root: string} => {
  try {
    const root = resolveRepoRoot(given);

    return {mainRoot: resolveMainWorktreeRoot(root), root};
  } catch (error: unknown) {
    process.stderr.write(
      `gaia audit: refused: no main checkout resolves from ${given}: ${error instanceof Error ? error.message : String(error)}\n`
    );

    return undefined;
  }
};

const askSpecialistQuestion = (args: readonly string[]): number => {
  const parsed = parseSpecialistQuestionArguments(args, process.cwd());

  if (!parsed.ok) return refuseArguments(parsed.message);

  const roots = resolveRoots(parsed.value.root);

  return roots === undefined ?
      EXIT.refused
    : runSpecialistQuestion(realEffects, {...parsed.value, ...roots});
};

const askExempt = (args: readonly string[]): number => {
  const parsed = parseExemptArguments(args);

  if (!parsed.ok) return refuseArguments(parsed.message);

  const roots = resolveRoots(parsed.value.root);

  return roots === undefined ?
      EXIT.refused
    : runExempt(realEffects, {...parsed.value, root: roots.root});
};

// Exit: 0, 2 on a usage error or a `--root` with no main checkout, or 1 on an
// unexpected error, such as no `--root` outside a git checkout.
const printRuns = (args: readonly string[]): number => {
  const parsed = parseRunsArguments(args, process.cwd());

  if (!parsed.ok) return refuseArguments(parsed.message);

  const roots = resolveRoots(parsed.root);

  if (roots === undefined) return EXIT.refused;

  const context = {effects: realEffects, mainRoot: roots.mainRoot};

  for (const line of runsLines(context, parsed.pr)) {
    process.stdout.write(`${line}\n`);
  }

  return EXIT.clean;
};

/** The `audit` subcommand. */
export const run = async (args: string[]): Promise<number> => {
  if (args[0] === 'gate-paths') return runGatePaths(args.slice(1));

  if (args[0] === 'specialist-question') {
    return askSpecialistQuestion(args.slice(1));
  }

  if (args[0] === 'exempt') return askExempt(args.slice(1));
  if (args[0] === 'runs') return printRuns(args.slice(1));

  const parsed = parseAuditArguments(args, process.cwd());

  if (!parsed.ok) return refuseArguments(parsed.message);

  const roots = resolveRoots(parsed.value.root);

  if (roots === undefined) return EXIT.refused;

  const {mainRoot, root} = roots;

  return runAudit(
    realEffects,
    {
      ...parsed.value,
      driver: realPathOrEmpty(fileURLToPath(import.meta.url)),
      mainDriver: realPathOrEmpty(path.join(mainRoot, '.gaia/cli/gaia')),
      mainRoot,
      recordedDriver: path.join(
        realPathOrEmpty(path.join(mainRoot, '.gaia/cli')),
        'gaia'
      ),
      root,
      sessionId: process.env.CLAUDE_CODE_SESSION_ID,
    },
    auditFlow
  );
};
