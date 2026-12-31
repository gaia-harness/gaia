/**
 * The stated requirement a finding says it breaks: a claim counts only when the
 * run's own brief holds that requirement.
 */
import type {RecordFinding} from './record.js';
import {oneLine} from './requirement-quotes.js';
import type {Finding, FlowContext, Requirement} from './state.js';

// Shorter text is too likely to sit inside any evidence by chance.
const MINIMUM_QUOTED_LENGTH = 12;

export type BriefRequirement = Pick<Requirement, 'id' | 'text'>;

type RequirementContext = {state: Pick<FlowContext['state'], 'requirements'>};

// The distilled requirements the brief was rendered from, not the rendered
// lines: a source can hold any character, a newline included. Each text is
// matched as the brief prints it, collapsed to one line.
export const briefRequirements = ({
  state,
}: RequirementContext): BriefRequirement[] =>
  state.requirements.map(({id, text}) => ({id, text: oneLine(text)}));

// The requirements `text` quotes, verbatim. A requirement whose text sits
// inside a longer requirement `text` also quotes is part of that quote, not
// quoted on its own.
export const quotedIn = (
  text: string,
  requirements: readonly BriefRequirement[]
): BriefRequirement[] => {
  const quoted = requirements.filter(
    (requirement) =>
      requirement.text.length >= MINIMUM_QUOTED_LENGTH &&
      text.includes(requirement.text)
  );

  return quoted.filter(
    (requirement) =>
      !quoted.some(
        (other) =>
          other.text.length > requirement.text.length &&
          other.text.includes(requirement.text)
      )
  );
};

/**
 * Whether a check of the brief agreed with the claim `finding` makes. A break
 * keeps its own mark, so only the check's answer says so of one.
 */
export const isAdmittedClaim = ({
  admittedAs,
  isRequirementUnchecked,
}: Finding): boolean =>
  admittedAs === 'requirement' ||
  (admittedAs === 'fix-break' && isRequirementUnchecked === false);

/** The claim `finding` may be published with: none that a check has yet to answer. */
export const publishableClaim = ({
  isRequirementUnchecked,
  requirement,
}: Finding): Pick<Finding, 'requirement'> =>
  requirement === undefined || isRequirementUnchecked === true ?
    {}
  : {requirement};

/**
 * Gives `finding` the requirement `stated` names, in the brief's own words,
 * unless it has one or a check rejected its claim. Text from a model: an
 * unknown id, or a text that is not that requirement's, is no claim.
 */
export const claimRequirement = (
  context: RequirementContext,
  finding: Finding,
  stated: unknown
): void => {
  if (
    finding.requirement !== undefined ||
    finding.isRequirementRejected === true ||
    stated === null ||
    typeof stated !== 'object'
  ) {
    return;
  }

  const {id, text} = stated as {id?: unknown; text?: unknown};

  if (typeof id !== 'string' || typeof text !== 'string') return;

  const [requirement] = quotedIn(
    oneLine(text),
    briefRequirements(context).filter((candidate) => candidate.id === id)
  );

  if (requirement === undefined) return;

  finding.requirement = requirement;

  // The check of a break's claim is asked by this mark, since the break's own
  // mark keeps it out of the other findings' check.
  if (finding.admittedAs === 'fix-break') finding.isRequirementUnchecked = true;
};

/**
 * `finding`, carried from an earlier run, with the requirement it breaks as this
 * run's brief numbers it, or without one the brief no longer states. Matched by
 * text: each run numbers its requirements anew.
 */
export const withCarriedRequirement = (
  context: RequirementContext,
  {
    admittedAs,
    isRequirementUnchecked,
    requirement: claimed,
    ...finding
  }: Finding
): Finding => {
  const requirement = briefRequirements(context).find(
    ({text}) => text === claimed?.text
  );

  // A break stays one whatever the brief now states, but the check's answer was
  // on the dropped claim, not on one a re-report makes.
  if (requirement === undefined) {
    return admittedAs === 'fix-break' ? {...finding, admittedAs} : finding;
  }

  return {
    ...finding,
    ...(admittedAs === undefined ? {} : {admittedAs}),
    ...(isRequirementUnchecked === undefined ? {} : {isRequirementUnchecked}),
    requirement,
  };
};

/** `withCarriedRequirement` for a finding still in its record. */
export const withCurrentRequirement = (
  context: RequirementContext,
  {requirement: claimed, ...prior}: RecordFinding
): RecordFinding => {
  const requirement = briefRequirements(context).find(
    ({text}) => text === claimed?.text
  );

  return requirement === undefined ? prior : (
      {...prior, requirement: {...claimed, ...requirement}}
    );
};
