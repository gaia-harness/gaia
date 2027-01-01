/**
 * `gaia-maintainer truth <step>`: finds statements in GAIA's own text that the
 * code no longer makes true, and wording that can work better for Claude, and
 * fixes both. The steps, and when to stop for the maintainer, are in
 * `.claude/skills/gaia-truth/SKILL.md`.
 */
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import type {Effects} from '../audit/effects.js';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {resolveMainWorktreeRoot} from '../util/main-root.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {createSubcommandRouter} from '../util/router.js';
import type {SubcommandHandler} from '../util/router.js';
import {findingStop, settlingStop} from './budget.js';
import {calibrate} from './calibrate.js';
import {
  check,
  DEFAULT_CHECK_CAP_USD,
  FEWEST_STATEMENTS_IN_A_REPEAT,
} from './check.js';
import {recordFixes} from './fix-store.js';
import {writeLedger} from './ledger-store.js';
import {buildReport} from './report.js';
import {claimFixes, fixArea, wordingFixes} from './run-fixes.js';
import {alone} from './run-lock.js';
import {confirmTree, judgedTree, readRun, writeRun} from './run-record.js';
import {recordEvent} from './run-store.js';
import {AREAS} from './scope.js';
import type {Area} from './scope.js';
import {runSweep} from './stages.js';
import {openRun, setOpenRun, startRun} from './start.js';
import {readFlags, readUsd, registerLedger, say} from './step.js';
import type {Surroundings} from './step.js';
import type {SweepContext} from './sweep-context.js';
import {removeWorktree} from './worktrees.js';

const HELP_TEXT = `Usage: gaia-maintainer truth <step> [args]

  start [--full] [--cap <usd>]          Open a run: pin a commit, list what to read and judge.
                                        Without --full, only what changed since the last run.
  run [--past-projection] [--cap <usd>] Run or resume every stage. --past-projection goes on
                                        after a projection stop; --cap changes the run's cap.
  report                                Write and print what the run found, cost and left.
  fix --area <area> [--wording]         Apply one area's fixes to the current worktree.
                                        Areas: ${AREAS.join(', ')}.
  fixed --ids <id,id>                   Record fixes made by hand.
  charge --usd <n> --for <text>         Count money spent outside the tool, such as an audit.
  check [--base <ref>] [--plan] [--cap <usd>]
                                        Before a pull request's first audit: judge its new text and
                                        the recorded claims it put in doubt, and list the removed
                                        paths and flags still named. Compares HEAD with where it left
                                        origin/main, or --base. --plan makes no model call.
                                        When --base is a commit that a finished check of this
                                        branch read, it judges nothing below ${FEWEST_STATEMENTS_IN_A_REPEAT} statements.
                                        The cap is $${DEFAULT_CHECK_CAP_USD} unless --cap says otherwise.
  calibrate --sample <file> [--cap <usd>]
                                        Check the sweep against text with known answers, under
                                        its own limit. Later calls resume without --sample.
  calibrate --again-main [--cap <usd>]  Check today's main again, keeping the answers for the
                                        other text. Later calls resume without --again-main.
  calibrate --answers <file>            Take the answers copied from calibration's page.
  finish                                Write the ledger, close the run, remove its worktrees.
  abandon                               Close the run and remove its worktrees, with no ledger write.

run, check and calibrate exit ${EXIT_CODES.COULD_NOT_RUN} when they stopped before the end; the reason is on stdout.
`;

const DEFAULT_CAP_USD = 1000;

const requireRun = ({effects, mainRoot}: Surroundings): string => {
  const runFolder = openRun(effects, mainRoot);

  if (runFolder === undefined) {
    throw new Error('no run is open; start one with: truth start');
  }

  return runFolder;
};

const contextOf = (around: Surroundings): SweepContext => ({
  ...around,
  children: new Set(),
  runFolder: requireRun(around),
});

const start = (around: Surroundings, args: string[]): number => {
  const {cap, full} = readFlags(args, {
    cap: {type: 'string'},
    full: {type: 'boolean'},
  });
  const {effects, mainRoot} = around;

  // Before the run opens, so a failure here leaves none behind.
  registerLedger(around);

  const runFolder = startRun(effects, mainRoot, {
    capUsd: cap === undefined ? DEFAULT_CAP_USD : readUsd('--cap', cap),
    isFull: full === true,
    seed: Math.floor(effects.now().getTime() / 1000),
  });
  const {commit, mode} = readRun(effects, runFolder);

  say(`opened ${runFolder}\nmode ${mode}, commit ${commit}`);

  return EXIT_CODES.OK;
};

const runStep = async (
  around: Surroundings,
  args: string[]
): Promise<number> => {
  const flags = readFlags(args, {
    cap: {type: 'string'},
    'past-projection': {type: 'boolean'},
  });
  const context = contextOf(around);
  const {effects, runFolder} = context;

  if (flags.cap !== undefined) {
    const capUsd = readUsd('--cap', flags.cap);

    writeRun(effects, runFolder, {
      ...readRun(effects, runFolder),
      capUsd,
      findingUsd: findingStop(capUsd),
      settlingUsd: settlingStop(capUsd),
    });
  }

  const stop = await runSweep(context, {
    isPastProjection: flags['past-projection'] === true,
  });

  if (stop === undefined) {
    say('every stage ran; next: truth report, which counts what got no answer');

    return EXIT_CODES.OK;
  }

  say(`stopped (${stop.reason}): ${stop.detail}`);

  return EXIT_CODES.COULD_NOT_RUN;
};

const report = (around: Surroundings, args: string[]): number => {
  readFlags(args, {});

  const context = contextOf(around);
  const text = buildReport(context);

  around.effects.writeFile(path.join(context.runFolder, 'report.md'), text);
  say(text);

  return EXIT_CODES.OK;
};

const fix = (around: Surroundings, args: string[]): number => {
  const {area, wording} = readFlags(args, {
    area: {type: 'string'},
    wording: {type: 'boolean'},
  });
  const {effects, mainRoot, repoRoot} = around;

  if (!AREAS.includes(area as Area)) {
    throw new Error(`--area takes one of ${AREAS.join(', ')}`);
  }

  // The main checkout stays on main; fixes belong on a branch in a worktree.
  if (repoRoot === mainRoot) {
    throw new Error('run this in the worktree of the fix branch');
  }

  const results = fixArea(effects, requireRun(around), {
    area: area as Area,
    isWording: wording === true,
    root: repoRoot,
  });

  for (const {copies, id, note, path: file, status} of results) {
    const extra = [...copies, ...(note === undefined ? [] : [note])].join(', ');

    say([status, id, file, extra].join('\t').trimEnd());
  }

  say(
    `${results.length} fixes, ${results.filter(({status}) => status === 'by-hand').length} to finish by hand`
  );

  return EXIT_CODES.OK;
};

const fixed = (around: Surroundings, args: string[]): number => {
  const {ids = ''} = readFlags(args, {ids: {type: 'string'}});
  const {effects} = around;
  const runFolder = requireRun(around);
  const known = new Set(
    [
      ...claimFixes(effects, runFolder),
      ...wordingFixes(effects, runFolder),
    ].map(({id}) => id)
  );
  const asked = ids.split(',').filter((id) => id !== '');
  const unknown = asked.filter((id) => !known.has(id));

  if (asked.length === 0 || unknown.length > 0) {
    throw new Error(
      `--ids takes the ids of this run's fixes; not one: ${unknown.join(', ') || 'none given'}`
    );
  }

  recordFixes(
    effects,
    runFolder,
    Object.fromEntries(asked.map((id) => [id, {isDone: true}]))
  );

  return EXIT_CODES.OK;
};

const charge = (around: Surroundings, args: string[]): number => {
  const flags = readFlags(args, {
    for: {type: 'string'},
    usd: {type: 'string'},
  });

  if (flags.usd === undefined || flags.for === undefined) {
    throw new Error('charge takes --usd <n> and --for <text>');
  }

  recordEvent(around.effects, requireRun(around), {
    costUsd: readUsd('--usd', flags.usd),
    for: flags.for,
    kind: 'charge',
  });

  return EXIT_CODES.OK;
};

const closeRun = (
  {effects, mainRoot}: Surroundings,
  runFolder: string
): void => {
  // Closed first, so a tree git refuses to remove does not leave the run open.
  setOpenRun(effects, mainRoot, null);

  const trees = new Set([
    confirmTree(runFolder, readRun(effects, runFolder)),
    judgedTree(runFolder),
  ]);

  const failures: string[] = [];

  for (const folder of trees) {
    try {
      removeWorktree(effects, {folder, mainRoot});
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);

      failures.push(
        `${reason}\nremove it with: git -C ${mainRoot} worktree remove --force ${folder}`
      );
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `the run is closed, and these worktrees are left:\n${failures.join('\n')}`
    );
  }
};

const finish = (around: Surroundings, args: string[]): number => {
  readFlags(args, {});

  const {effects, mainRoot} = around;
  const runFolder = requireRun(around);
  const {notExtracted, notReadForWording} = writeLedger(
    effects,
    mainRoot,
    runFolder
  );

  closeRun(around, runFolder);
  say(
    `wrote the ledger; the next run takes ${notExtracted.length} files whole for claims and reads ${notReadForWording.length} for wording`
  );

  return EXIT_CODES.OK;
};

const abandon = (around: Surroundings, args: string[]): number => {
  readFlags(args, {});
  closeRun(around, requireRun(around));
  say('closed the run; the ledger is unchanged');

  return EXIT_CODES.OK;
};

const STEPS = {
  abandon: alone(abandon),
  calibrate: alone(calibrate),
  charge,
  // It locks its own run folder, so checks and a sweep can run side by side.
  check,
  finish: alone(finish),
  fix,
  fixed,
  report,
  run: alone(runStep),
  start: alone(start),
};

/** Runs one step, with a refusal printed as one line instead of a stack. */
const stepHandler =
  (
    step: (around: Surroundings, args: string[]) => number | Promise<number>,
    effects: Effects,
    cwd: () => string
  ): SubcommandHandler =>
  async (args) => {
    try {
      const repoRoot = resolveRepoRoot(cwd());

      return await step(
        {effects, mainRoot: resolveMainWorktreeRoot(repoRoot), repoRoot},
        args
      );
    } catch (error: unknown) {
      structuredError({
        code: 'truth_step_refused',
        message: error instanceof Error ? error.message : String(error),
      });

      return EXIT_CODES.INVALID_ARGUMENTS;
    }
  };

export const createTruthCommand = (
  effects: Effects,
  cwd: () => string = () => process.cwd()
): ((argv: readonly string[]) => Promise<number>) =>
  createSubcommandRouter({
    handlers: Object.fromEntries(
      Object.entries(STEPS).map(([name, step]) => [
        name,
        stepHandler(step, effects, cwd),
      ])
    ),
    helpText: HELP_TEXT,
  });

export const run = createTruthCommand(realEffects);
