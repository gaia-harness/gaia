import {challengeFindings} from './challenge.js';
import {waitForCi} from './ci.js';
import {checkDirection} from './direction-check.js';
import {repairFinalGate} from './fix-final-gate.js';
import {runFix} from './fix.js';
import {runOracles} from './gate-oracles.js';
import {judgeFinding} from './judge.js';
import {runPrReview} from './pr-review.js';
import {recordPreexisting} from './preexisting-settle.js';
import {readProse, runProseCheck} from './prose-check.js';
import {runReviewPair} from './review-pair.js';
import {routeAudit} from './route.js';
import {runReview} from './run-review.js';
import {runSuite} from './suite.js';
import {runWorthiness} from './worthiness-pass.js';

/** The steps the specialist flow orders; vitest swaps in fakes. */
export type FlowSteps = {
  challengeFindings: typeof challengeFindings;
  checkDirection: typeof checkDirection;
  judgeFinding: typeof judgeFinding;
  readProse: typeof readProse;
  recordPreexisting: typeof recordPreexisting;
  repairFinalGate: typeof repairFinalGate;
  routeAudit: typeof routeAudit;
  runFix: typeof runFix;
  runOracles: typeof runOracles;
  runProseCheck: typeof runProseCheck;
  runPrReview: typeof runPrReview;
  runReview: typeof runReview;
  runReviewPair: typeof runReviewPair;
  runSuite: typeof runSuite;
  runWorthiness: typeof runWorthiness;
  waitForCi: typeof waitForCi;
};

export const flowSteps: FlowSteps = {
  challengeFindings,
  checkDirection,
  judgeFinding,
  readProse,
  recordPreexisting,
  repairFinalGate,
  routeAudit,
  runFix,
  runOracles,
  runProseCheck,
  runPrReview,
  runReview,
  runReviewPair,
  runSuite,
  runWorthiness,
  waitForCi,
};
