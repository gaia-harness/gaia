/**
 * The PR description as a review reads it: claims about what the change does,
 * to hold the code to. Only a first review of the whole
 * branch gets it: one that reads part of the branch would call the claims about
 * the rest false.
 */
import path from 'node:path';
import type {AuditRecord, RecordFinding} from './record.js';
import type {ReviewCall} from './run-review.js';
import type {FlowContext} from './state.js';
import {PR_BODY_FILE} from './state.js';
import {isRecord, isSecurityCategory, stringOrEmpty} from './step-helpers.js';

/** The whole description's file in an audit folder; a run whose description is empty writes none. */
export const DESCRIPTION_FILE_NAME = 'description.md';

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
    if (!isRecord(entry) || !isPrBody(entry.file)) return entry;

    const claim = {...entry, file: PR_BODY_FILE, requirement: undefined};

    return entry.security === true || isSecurityCategory(entry) ?
        claim
      : {...claim, severity: 'Minor'};
  });

/** A Minor on the description, which a run that reads only new changes does not check again. */
export const isDescriptionMinor = ({file, severity}: RecordFinding): boolean =>
  file === PR_BODY_FILE && severity === 'Minor';

/**
 * Whether `seed` holds a Minor on a description other than this run's. An
 * audit folder that is gone, or holds no description, proves nothing.
 */
export const isDescriptionChanged = (
  {descriptionFile, effects}: Pick<FlowContext, 'descriptionFile' | 'effects'>,
  seed: AuditRecord
): boolean => {
  if (!(seed.findings ?? []).some(isDescriptionMinor)) return false;

  const earlier = effects.readFile(
    path.join(seed.audit_folder, DESCRIPTION_FILE_NAME)
  );

  return (
    earlier !== undefined &&
    (descriptionFile === undefined ||
      earlier !== effects.readFile(descriptionFile))
  );
};
