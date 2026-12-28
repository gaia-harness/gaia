/** Runs a route with extra review entries, for comparing what each run leaves. */
import {runDefaultFlow} from '../default-flow.js';
import {addFindings} from '../review.js';
import {runFlow} from '../run.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {harness as lightHarness} from './run-harness.js';

// What a `route` run does when its reviews also raise `raw`.
export const outcomeOf = async (
  route: 'default' | 'light' | 'specialist',
  raw: Record<string, unknown>[]
) => {
  const isDefault = route === 'default';
  const flow = isDefault ? defaultHarness({}) : lightHarness({route});
  const {context, log, steps} = flow;
  const {runReview} = steps;

  // In place, since the harness's review pair calls the steps it holds.
  steps.runReview = async (reading, reviewCall, range) => [
    ...(await runReview(reading, reviewCall, range)),
    ...addFindings(context, reviewCall.step, raw),
  ];

  await ('runReviewPair' in steps ?
    runFlow(context, steps)
  : runDefaultFlow(context, steps));

  const {findings, leftovers, noteFindings = []} = context.state;

  return {notes: noteFindings.length, rest: {findings, leftovers, log}};
};
