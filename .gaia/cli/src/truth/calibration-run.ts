/** Runs calibration's cases one after another, under one dollar limit for them all. */
import type {Effects} from '../audit/effects.js';
import {caseFolder, CASES, prepareCase} from './calibration-cases.js';
import type {CaseName} from './calibration-cases.js';
import {readRun, writeRun} from './run-record.js';
import {readSpend} from './run-store.js';
import type {Stop} from './runner.js';
import {runSweep} from './stages.js';
import type {SweepContext} from './sweep-context.js';
import {carryBaseline} from './usage.js';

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

/** Runs or resumes every case; the stop says why some are not done. */
export const runCases = async (
  context: SweepContext,
  capUsd: number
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

      carryBaseline(effects, {
        from,
        spentUsd: readSpend(effects, from).totalUsd,
        to: own.runFolder,
      });
    }

    // The sample is fixed, so there is nothing to project: the limit holds alone.
    // eslint-disable-next-line no-await-in-loop -- each case's limit counts what the one before it spent
    const stop = await runSweep(own, {isPastProjection: true});

    if (stop !== undefined) return {...stop, detail: `${name}: ${stop.detail}`};
  }

  return undefined;
};
