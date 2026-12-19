/** `truth calibrate`: checks the sweep against text whose answers are known. */
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {answeredSoFar} from './batch-answers.js';
import {
  caseFolder,
  CASES,
  checksFolder,
  keepSample,
  readSample,
  removeCaseTrees,
} from './calibration-cases.js';
import type {CaseName} from './calibration-cases.js';
import {
  catchRates,
  gradeCases,
  knownClaims,
  newFinds,
} from './calibration-grade.js';
import type {Check, KnownClaim} from './calibration-grade.js';
import {
  explainFindings,
  findingsToShow,
  markCheck,
  recordMarks,
} from './calibration-marks.js';
import {buildPage} from './calibration-page.js';
import {projectFullRun, REPEATS_PER_HOLD} from './calibration-rates.js';
import type {ProjectedStage} from './calibration-rates.js';
import {
  calibrationSpend,
  finishSettingAside,
  isSettingAside,
  limitFor,
  runCases,
  setMainAside,
} from './calibration-run.js';
import {list, reportText, usd} from './markdown.js';
import type {Stop} from './progress.js';
import {readSpend} from './run-store.js';
import {readPlan, STAGES} from './stage-plan.js';
import {readFlags, readUsd, registerLedger, say} from './step.js';
import type {Surroundings} from './step.js';
import type {SweepContext} from './sweep-context.js';

const DEFAULT_CAP_USD = 60;

const gradeOf = ({isPassed}: Check): string => {
  if (isPassed === undefined) return 'OPEN';

  return isPassed ? 'PASS' : 'FAIL';
};

const projectionLines = (stages: readonly ProjectedStage[]): string[] => {
  const total = stages.reduce(
    (sum, {rate = 0, units}) => sum + rate * units,
    0
  );
  const unmeasured = stages.filter(({rate}) => rate === undefined);
  const allowance = stages.reduce((sum, {allowance: own = 0}) => sum + own, 0);

  return [
    ...stages.map(({rate, stage, unit, units}) =>
      rate === undefined ?
        `${stage}: not measured`
      : `${stage}: $${rate.toFixed(4)} a ${unit}, ${units.toFixed(1)} units, ${usd(rate * units)}`
    ),
    `total of the stages with a rate: ${usd(total)}${
      unmeasured.length === 0 ?
        ''
      : `, without ${unmeasured.map(({stage}) => stage).join(', ')}`
    }`,
    ...(allowance > 0 ?
      [
        `${allowance.toFixed(1)} of the units to confirm are an allowance, not measured here: 1 in ${REPEATS_PER_HOLD} of the claims whose second look would be repeated and was not`,
      ]
    : []),
    'fix pull requests and their audits come on top',
    'the doubtful share comes from claims known to be true, so claims that are false today come on top too',
  ];
};

/** The batches that still owe rows (`left`), or were closed without some (`missing`). */
export const batchesWith = (
  {effects, mainRoot}: Pick<SweepContext, 'effects' | 'mainRoot'>,
  rowsOf: 'left' | 'missing',
  cases: readonly CaseName[] = CASES
): string[] =>
  cases.flatMap((name) => {
    const runFolder = caseFolder(mainRoot, name);

    return STAGES.flatMap((stage) =>
      readPlan(effects, runFolder, stage)
        .filter(
          ({id, rows}) =>
            answeredSoFar({effects, runFolder}, {id, input: rows})[rowsOf]
              .length > 0
        )
        .map(({id}) => `${name}: ${id}`)
    );
  });

const buildCalibrationReport = (
  context: SweepContext,
  checks: readonly Check[],
  known: readonly KnownClaim[]
): string => {
  const sections: [string, string][] = [
    [
      'Checks',
      list(
        checks.map(
          (check) => `${gradeOf(check)} ${check.name}: ${check.detail}`
        )
      ),
    ],
    ['Catch rate, measured and not graded', list(catchRates(known))],
    [
      'New finds',
      list(
        newFinds(known).map(
          ({claim, confirmation}) =>
            `${claim.path}:${claim.line}: ${claim.claim} In truth: ${confirmation?.truth ?? ''}`
        )
      ),
    ],
    [
      'Batches that still owe answers, asked again by the next call',
      list(batchesWith(context, 'left')),
    ],
    [
      'Batches closed with rows missing, not asked again',
      list(batchesWith(context, 'missing')),
    ],
    [
      'Claims dropped, their line outside the range asked for',
      list(
        CASES.map(
          (name) =>
            `${name}: ${readSpend(context.effects, caseFolder(context.mainRoot, name)).droppedClaims}`
        )
      ),
    ],
    ['Spend', `${usd(calibrationSpend(context))} over every case.`],
    [
      'Projected full run',
      list(projectionLines(projectFullRun(context, known))),
    ],
  ];

  return reportText('# Calibration of the truth sweep', sections);
};

/** Only today's main is asked again, so another case may owe nothing: the run after the move would pay for it. */
const setOnlyMainAside = (context: SweepContext): string => {
  const owing = batchesWith(
    context,
    'left',
    CASES.filter((name) => name !== 'main')
  );

  if (owing.length > 0) {
    throw new Error(
      `other cases still owe answers (${owing.join(', ')}); call calibrate without --again-main`
    );
  }

  return setMainAside(context);
};

const sayStop = ({detail, reason}: Stop): number => {
  say(
    `stopped (${reason}): ${detail}\nrun calibrate again to go on; --cap raises the limit`
  );

  return EXIT_CODES.COULD_NOT_RUN;
};

export const calibrate = async (
  around: Surroundings,
  args: string[]
): Promise<number> => {
  const flags = readFlags(args, {
    'again-main': {type: 'boolean'},
    answers: {type: 'string'},
    cap: {type: 'string'},
    sample: {type: 'string'},
  });
  const {effects, mainRoot, repoRoot} = around;
  const folder = checksFolder(mainRoot);
  const context: SweepContext = {
    ...around,
    children: new Set(),
    runFolder: folder,
  };
  const capUsd =
    flags.cap === undefined ? DEFAULT_CAP_USD : readUsd('--cap', flags.cap);

  // The answers belong to the findings that the flag sets aside.
  if (flags['again-main'] === true && flags.answers !== undefined) {
    throw new Error('--again-main and --answers go in separate calls');
  }

  if (flags.sample !== undefined) {
    keepSample(context, path.resolve(repoRoot, flags.sample));
  }

  readSample(context);

  if (flags.answers !== undefined && isSettingAside(context)) {
    throw new Error(
      'the findings these answers are to are being set aside; call calibrate without --answers'
    );
  }

  // A move an earlier call left part done is finished first, flag or not.
  const aside =
    finishSettingAside(context) ??
    (flags['again-main'] === true ? setOnlyMainAside(context) : undefined);

  if (aside !== undefined) {
    say(
      `moved the last check of today's main to ${aside}; what it cost no longer counts toward the limit`
    );
  }

  // On every call, so one that failed here is made good by the next.
  registerLedger(around);

  const stopped = await runCases(context, capUsd);

  if (stopped !== undefined) return sayStop(stopped);

  if (flags.answers !== undefined) {
    recordMarks(context, path.resolve(repoRoot, flags.answers));
  }

  const unexplained = await explainFindings(
    context,
    limitFor(context, 'main', capUsd)
  );

  if (unexplained !== undefined) return sayStop(unexplained);

  const known = knownClaims(context);
  const marking = markCheck(context);
  const report = buildCalibrationReport(
    context,
    [...gradeCases(context, known), marking],
    known
  );
  const page = path.join(folder, 'page.html');
  const reportFile = path.join(folder, 'report.md');

  effects.writeFile(reportFile, report);
  effects.writeFile(page, buildPage(findingsToShow(context)));
  say(report);

  if (marking.isPassed === undefined) {
    say(
      `findings to mark: ${page}\nthen: truth calibrate --answers <file with the copied lines>`
    );
  } else {
    removeCaseTrees(context);
  }

  return EXIT_CODES.OK;
};
