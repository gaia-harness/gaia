/**
 * `truth check`: judges what one branch may have made false, with the sweep's
 * own stages. It reads the claim ledger and never writes it.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {EXIT_CODES} from '../exit.js';
import {findingStop} from './budget.js';
import {checkText, planText, skipText} from './check-report.js';
import {selectForCheck} from './check-select.js';
import type {Commits, Selection} from './check-select.js';
import {ledgerFolder, unreadChunks} from './ledger-store.js';
import {usd} from './markdown.js';
import {openState} from './open-state.js';
import {runAlone} from './run-lock.js';
import {judgedTree, readStart, writeRun, writeStart} from './run-record.js';
import {readJson, writeJson} from './run-store.js';
import {extractedClaims, settleRun} from './settle.js';
import {isPlanned} from './stage-plan.js';
import {extractClaims, judgeAndSettle} from './stages.js';
import {readFlags, readUsd, registerLedger, say} from './step.js';
import type {Surroundings} from './step.js';
import type {SweepContext} from './sweep-context.js';
import {openTree} from './tree.js';
import {addWorktree, currentMain, git, removeWorktree} from './worktrees.js';

export const DEFAULT_CHECK_CAP_USD = 15;

/** A repeat check with fewer statements than this finds too little for what judging costs. */
export const FEWEST_STATEMENTS_IN_A_REPEAT = 20;

const commitsOf = (
  {effects, mainRoot, repoRoot}: Surroundings,
  baseRef: string | undefined
): Commits => {
  if (git(effects, repoRoot, ['status', '--porcelain']) !== '') {
    throw new Error('commit your changes first: the check reads HEAD');
  }

  const against = baseRef ?? currentMain(effects, mainRoot);
  const head = git(effects, repoRoot, ['rev-parse', 'HEAD']);
  const base = git(effects, repoRoot, ['merge-base', against, head]);

  if (base === head) throw new Error('HEAD adds nothing to its base');

  return {base, head};
};

const selectionFile = (runFolder: string): string =>
  path.join(runFolder, 'selection.json');

const baseTree = (runFolder: string): string => path.join(runFolder, 'base');

/** Names the folder by both commits, so the same command goes on where it stopped. */
const checkFolder = (mainRoot: string, {base, head}: Commits): string =>
  path.join(
    ledgerFolder(mainRoot),
    'branch-checks',
    `${head.slice(0, 12)}-${base.slice(0, 12)}`
  );

/** Written once a check of this commit has nothing left that the same command would ask about, which can leave claims or text it gave up on. */
const finishedFile = (mainRoot: string, commit: string): string =>
  path.join(ledgerFolder(mainRoot), 'finished-checks', `${commit}.json`);

// Empty on a detached HEAD, which then never counts as a branch checked before.
const currentBranch = ({effects, repoRoot}: Surroundings): string =>
  git(effects, repoRoot, ['branch', '--show-current']);

/** Whether `--base` names `base`, and a finished check of this same branch already read the text up to it. */
const isRepeatOf = (
  around: Surroundings,
  {base}: Commits,
  baseRef: string | undefined
): boolean => {
  // A merge base that `--base` does not name can be a commit nobody meant to count from.
  if (
    baseRef === undefined ||
    git(around.effects, around.repoRoot, [
      'rev-parse',
      '--verify',
      `${baseRef}^{commit}`,
    ]) !== base
  ) {
    return false;
  }

  const finished = readJson(
    around.effects,
    finishedFile(around.mainRoot, base)
  ) as undefined | {branch: string};
  const branch = currentBranch(around);

  return branch !== '' && finished?.branch === branch;
};

const selectOnce = (
  {effects, mainRoot}: Surroundings,
  runFolder: string,
  commits: Commits
): Selection => {
  const stored = readJson(effects, selectionFile(runFolder)) as
    Selection | undefined;

  if (stored !== undefined) return stored;

  addWorktree(effects, {
    commit: commits.base,
    folder: baseTree(runFolder),
    mainRoot,
  });

  const {plan, selection} = selectForCheck(effects, mainRoot, {
    commits,
    trees: {
      base: openTree(effects, baseTree(runFolder)),
      head: openTree(effects, judgedTree(runFolder)),
    },
  });

  // Written last, so a selection that was cut off is made again.
  writeStart(effects, runFolder, plan);
  writeJson(effects, selectionFile(runFolder), selection);

  return selection;
};

const removeTrees = (
  effects: Effects,
  mainRoot: string,
  runFolder: string
): void => {
  for (const folder of [baseTree(runFolder), judgedTree(runFolder)]) {
    try {
      removeWorktree(effects, {folder, mainRoot});
    } catch (error: unknown) {
      // The report is worth more than a clean folder.
      process.stderr.write(
        `truth: left the worktree ${folder}: ${error instanceof Error ? error.message : String(error)}\n`
      );
    }
  }
};

/** Whether claims or new text are left that the same command would ask about. */
const isStillOwed = (context: SweepContext): boolean => {
  const {effects, runFolder} = context;
  const tree = openTree(effects, judgedTree(runFolder));
  const {claims, judgments} = settleRun(effects, runFolder, tree);

  return openState(context, {claims, judgments, tree}).isOpen;
};

/** How many statements the check will judge, or nothing while some new text is still unread. */
const countStatements = (context: SweepContext): number | undefined => {
  const {effects, runFolder} = context;
  const tree = openTree(effects, judgedTree(runFolder));

  if (unreadChunks(context, tree, 'extract').length > 0) return undefined;

  return (
    readStart(effects, runFolder).recheck.length +
    extractedClaims(effects, runFolder, tree).length
  );
};

const checkIn = async (
  context: SweepContext,
  {
    branch,
    capUsd,
    commits,
    isPlan,
    isRepeat,
  }: {
    branch: string;
    capUsd: number;
    commits: Commits;
    isPlan: boolean;
    isRepeat: boolean;
  }
): Promise<number> => {
  const {effects, mainRoot, runFolder} = context;

  try {
    addWorktree(effects, {
      commit: commits.head,
      folder: judgedTree(runFolder),
      mainRoot,
    });
    writeRun(effects, runFolder, {
      capUsd,
      commit: commits.head,
      // The branch's own text is what gets fixed, so nothing is confirmed on main.
      confirmCommit: commits.head,
      findingUsd: findingStop(capUsd),
      id: path.basename(runFolder),
      isClaimsOnly: true,
      isJudgingExtracted: true,
      isLookingTwice: true,
      mode: 'check',
      seed: 0,
      settlingUsd: capUsd,
    });

    const selection = selectOnce(context, runFolder, commits);

    if (isPlan) {
      say(planText(context, selection));

      return EXIT_CODES.OK;
    }

    const extractingStopped = await extractClaims(context);
    const statementCount = countStatements(context);

    // A skip over a run folder that holds judging answers would hide what they found.
    if (
      isRepeat &&
      !isPlanned(effects, runFolder, 'judge-prose') &&
      extractingStopped === undefined &&
      statementCount !== undefined &&
      statementCount < FEWEST_STATEMENTS_IN_A_REPEAT
    ) {
      say(
        skipText(context, selection, {
          base: commits.base,
          fewest: FEWEST_STATEMENTS_IN_A_REPEAT,
          statementCount,
        })
      );

      return EXIT_CODES.OK;
    }

    const stop = await judgeAndSettle(context, {
      extractingStopped,
      isPastProjection: false,
    });

    say(checkText(context, selection));

    // A batch can stay unfinished after both attempts without enough failures to stop the run.
    const ended =
      stop ??
      (isStillOwed(context) ?
        {
          detail:
            'a batch was still unfinished after two tries, so some claims or new text still wait for an answer',
          reason: 'failures',
        }
      : undefined);

    if (ended === undefined) {
      writeJson(effects, finishedFile(mainRoot, commits.head), {branch});

      return EXIT_CODES.OK;
    }

    const raise =
      ['budget', 'projection'].includes(ended.reason) ?
        ` with a --cap above ${capUsd}. Finding may spend ${usd(findingStop(capUsd))} of a ${usd(capUsd)} cap`
      : '';

    say(
      `stopped (${ended.reason}): ${ended.detail}\nThe same command goes on from here${raise}.`
    );

    return EXIT_CODES.COULD_NOT_RUN;
  } finally {
    removeTrees(effects, mainRoot, runFolder);
  }
};

export const check = async (
  around: Surroundings,
  args: string[]
): Promise<number> => {
  const flags = readFlags(args, {
    base: {type: 'string'},
    cap: {type: 'string'},
    plan: {type: 'boolean'},
  });
  const {effects, mainRoot} = around;
  const capUsd =
    flags.cap === undefined ?
      DEFAULT_CHECK_CAP_USD
    : readUsd('--cap', flags.cap);
  const commits = commitsOf(around, flags.base);
  const runFolder = checkFolder(mainRoot, commits);
  const context = {...around, children: new Set<number>(), runFolder};

  registerLedger(around);

  return runAlone(effects, {folder: runFolder}, async () =>
    checkIn(context, {
      branch: currentBranch(around),
      capUsd,
      commits,
      isPlan: flags.plan === true,
      isRepeat: isRepeatOf(around, commits, flags.base),
    })
  );
};
