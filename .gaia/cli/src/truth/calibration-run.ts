/**
 * Runs calibration's cases one after another, under one dollar limit for them
 * all, and moves the case on today's main aside.
 */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {succeeded} from '../audit/step-helpers.js';
import {
  caseContext,
  caseFolder,
  CASES,
  checksFolder,
  prepareCase,
} from './calibration-cases.js';
import type {CaseName} from './calibration-cases.js';
import type {Stop} from './progress.js';
import {judgedTree, readRun, writeRun} from './run-record.js';
import {readJson, readSpend, writeJson} from './run-store.js';
import {runSweep} from './stages.js';
import type {SweepContext} from './sweep-context.js';
import {carryWindows} from './usage.js';
import {removeWorktree} from './worktrees.js';

/** Held while a case is being moved aside, so a later call can finish the move. */
const ASIDE_RECORD = 'setting-aside.json';

const isFile = (effects: Effects, file: string): boolean =>
  effects.readFile(file) !== undefined;

/** A move an earlier call began was cut off. */
export const isSettingAside = ({effects, mainRoot}: SweepContext): boolean =>
  isFile(effects, path.join(checksFolder(mainRoot), ASIDE_RECORD));

/** The number the check of today's main takes once it is moved aside. */
const asideNumber = (effects: Effects, runFolder: string): number => {
  let number = 1;

  while (isFile(effects, path.join(`${runFolder}-${number}`, 'run.json')))
    number += 1;

  return number;
};

/**
 * Names the check of today's main that the page shows. The start time is there
 * because a second check can read the same commit. A check made before the
 * start was recorded keeps its number, so its open page can still be answered.
 */
export const checkLineOf = (context: SweepContext): string => {
  const {effects, runFolder} = caseContext(context, 'main');
  const {commit, startedAt} = readRun(effects, runFolder);

  return `check ${startedAt ?? asideNumber(effects, runFolder)} at ${commit.slice(0, 12)}`;
};

/**
 * Finishes the move `setMainAside` began, and returns where the case went, or
 * nothing when none is under way. Each step is skipped or harmless once done.
 */
export const finishSettingAside = (
  context: SweepContext
): string | undefined => {
  const {effects, mainRoot, runFolder} = caseContext(context, 'main');
  const record = path.join(checksFolder(mainRoot), ASIDE_RECORD);
  const held = readJson(effects, record) as undefined | {number: number};

  if (held === undefined) return undefined;

  const aside = `${runFolder}-${held.number}`;

  if (!isFile(effects, path.join(aside, 'run.json'))) {
    succeeded('mv', effects.run('mv', [runFolder, aside]));
  }

  // The newest count of the plan's usage is this case's, not the one before it.
  carryWindows(effects, {
    from: aside,
    spentUsd: readSpend(effects, aside).totalUsd,
    to: runFolder,
  });

  // The record goes last: while it stands, the move is not done.
  const answered = ['report.md', 'page.html', 'marks.json']
    .map((name) => path.join(checksFolder(mainRoot), name))
    .filter((file) => isFile(effects, file));

  succeeded('mv', effects.run('mv', [...answered, record, aside]));

  return aside;
};

/**
 * Moves the case on today's main, and all that was written from it, to a folder
 * of its own beside it, so `prepareCase` makes the case again. Without a report
 * the case is not finished, and is resumed instead.
 */
export const setMainAside = (context: SweepContext): string => {
  const {effects, mainRoot, runFolder} = caseContext(context, 'main');
  const checks = checksFolder(mainRoot);

  if (!isFile(effects, path.join(checks, 'report.md'))) {
    throw new Error(
      'calibration has not finished since its last start; call calibrate without --again-main'
    );
  }

  const number = asideNumber(effects, runFolder);

  // Git may refuse this, and once the record stands every call retries the move.
  removeWorktree(effects, {folder: judgedTree(runFolder), mainRoot});
  writeJson(effects, path.join(checks, ASIDE_RECORD), {number});

  return finishSettingAside(context)!;
};

const spentOn = (
  effects: Effects,
  mainRoot: string,
  names: readonly CaseName[]
): number =>
  names.reduce(
    (sum, name) =>
      sum + readSpend(effects, caseFolder(mainRoot, name)).totalUsd,
    0
  );

export const calibrationSpend = ({effects, mainRoot}: SweepContext): number =>
  spentOn(effects, mainRoot, CASES);

/** What one case may spend in all, with what the others have spent taken off. */
export const limitFor = (
  {effects, mainRoot}: SweepContext,
  name: CaseName,
  capUsd: number
): number =>
  Number(
    (
      capUsd -
      spentOn(
        effects,
        mainRoot,
        CASES.filter((other) => other !== name)
      )
    ).toFixed(2)
  );

/**
 * Runs or resumes the `asked` cases, and only makes the others ready to grade;
 * the stop says why some are not done.
 */
export const runCases = async (
  context: SweepContext,
  {asked, capUsd}: {asked: readonly CaseName[]; capUsd: number}
): Promise<Stop | undefined> => {
  const {effects, mainRoot} = context;

  for (const name of CASES) {
    const own = prepareCase(context, name, capUsd);
    const limitUsd = limitFor(context, name, capUsd);

    writeRun(effects, own.runFolder, {
      ...readRun(effects, own.runFolder),
      capUsd,
      findingUsd: limitUsd,
      settlingUsd: limitUsd,
    });

    const before = CASES[CASES.indexOf(name) - 1];

    if (before !== undefined) {
      const from = caseFolder(mainRoot, before);

      carryWindows(effects, {
        from,
        spentUsd: readSpend(effects, from).totalUsd,
        to: own.runFolder,
      });
    }

    // The sample is fixed, so there is nothing to project: the limit holds alone.
    const stop =
      asked.includes(name) ?
        // eslint-disable-next-line no-await-in-loop -- each case's limit counts what the one before it spent
        await runSweep(own, {isPastProjection: true})
      : undefined;

    if (stop !== undefined) return {...stop, detail: `${name}: ${stop.detail}`};
  }

  return undefined;
};
