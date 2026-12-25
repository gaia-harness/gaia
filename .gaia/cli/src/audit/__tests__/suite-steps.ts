/** The full suite of a scripted flow whose test is not about it: it passes. */
import type {FlowSteps} from '../flow-steps.js';
import {git} from '../step-helpers.js';

export const passingSuite: FlowSteps['runSuite'] = async (context) => ({
  head: git(context, 'rev-parse', 'HEAD').stdout.trim(),
  isPassing: true,
  isTimedOut: false,
  logFile: 'suite.log',
});
