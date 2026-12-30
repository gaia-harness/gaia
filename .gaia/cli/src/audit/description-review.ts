/**
 * The PR description as a review reads it: claims about what the change does,
 * to hold the code to. Only a first review of the whole
 * branch gets it: one that reads part of the branch would call the claims about
 * the rest false.
 */
import type {ReviewCall} from './run-review.js';
import type {FlowContext} from './state.js';
import {PR_BODY_FILE} from './state.js';
import {stringOrEmpty} from './step-helpers.js';

/** What the first review's call adds; read after `firstReviewRange`, which can widen the plan. */
export const describedReview = ({
  descriptionFile,
  state: {tier},
}: FlowContext): Pick<ReviewCall, 'descriptionFile'> =>
  (
    descriptionFile !== undefined &&
    (tier === undefined || tier.tier === 'full')
  ) ?
    {descriptionFile}
  : {};

const isPrBody = (file: unknown): boolean =>
  stringOrEmpty(file).trim().toLowerCase() === PR_BODY_FILE.toLowerCase();

/**
 * Holds what a review says of the description itself to a Minor that breaks no
 * requirement: with nothing wrong in the code, it never parks a run or offers a
 * specialist audit. A security entry keeps its severity.
 */
export const cappedClaims = (raw: readonly unknown[]): unknown[] =>
  raw.map((entry) => {
    if (entry === null || typeof entry !== 'object' || !('file' in entry)) {
      return entry;
    }
    if (!isPrBody(entry.file)) return entry;

    const claim = {...entry, file: PR_BODY_FILE, requirement: undefined};

    return 'security' in entry && entry.security === true ?
        claim
      : {...claim, severity: 'Minor'};
  });
