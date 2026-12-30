/**
 * Whether the specialist audit is offered after the default one: a changed
 * path in the merge base's `specialist` path class, an enforcement path, or
 * the audit's own machinery; changed paths or an enforcement list that cannot
 * be read; a Critical or Major the default audit did not fix or refute, other
 * than one a person's accept settled or a recorded sibling;
 * or any finding the security handling holds. The classes are read from the
 * merge-base copy, so a branch cannot switch off its own offer, and an edit
 * to them takes effect only once it merges.
 */
import {settlingAccepts} from './accept-settle.js';
import {isAcceptedFinding} from './accept.js';
import {publicName} from './challenge.js';
import type {Effects} from './effects.js';
import {tryReadEnforcementPaths} from './fix-routing.js';
import {
  optionalMachineryPaths,
  THREAT_MODEL_PAGE,
  trustedMachineryPaths,
} from './machinery.js';
import {
  changedPaths,
  globMatcher,
  LEGACY_SIGNAL_FILES,
  PATH_CLASSES_FILE,
  readPathClasses,
} from './path-classes.js';
import {isHeldAsSecurity} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor, isSettledByCheck} from './state.js';

/**
 * The audit's own machinery: a change to it fires the offer whatever the
 * path classes say. The class file is machinery, under every name the
 * merge-base fallback reads: a branch that edits it is offered the
 * specialist audit.
 */
export const isMachinery = (file: string): boolean =>
  file === '.gaia/autonomy-protected-paths.json' ||
  file === PATH_CLASSES_FILE ||
  file === THREAT_MODEL_PAGE ||
  (LEGACY_SIGNAL_FILES as readonly string[]).includes(file) ||
  (optionalMachineryPaths as readonly string[]).includes(file) ||
  trustedMachineryPaths.some(
    (trusted) => file === trusted || file.startsWith(`${trusted}/`)
  );

// Enough named paths for a human to judge the offer; the rest are counted.
const MAXIMUM_NAMED_PATHS = 3;

/**
 * The offer and why: `reasons` for the terminal line, the counts for the
 * summary's hidden run line.
 */
export type SpecialistAuditSignal = {
  findingCounts: {critical: number; major: number; security: number};
  /** Every changed path that fired; undefined when the diff was unreadable. */
  firedPaths: string[] | undefined;
  isFired: boolean;
  reasons: string[];
};

/**
 * The refusal sentence for a malformed path-class file at the merge base,
 * or undefined when it is valid or absent. The preflight asks it before any
 * model call is paid for.
 */
export const signalFileProblem = (
  effects: Effects,
  machineryRoot: string
): string | undefined => {
  const result = readPathClasses(effects, machineryRoot);

  return result.ok ? undefined : result.message;
};

/** What reading the changed paths needs; the question before a run has no more. */
export type SignalPathContext = Pick<
  FlowContext,
  'auditFolder' | 'base' | 'effects' | 'machineryRoot' | 'root'
>;

const specialistGlobs = (context: SignalPathContext): readonly string[] => {
  const result = readPathClasses(context.effects, context.machineryRoot);

  if (!result.ok) throw new Error(result.message);

  return result.classes.specialist;
};

/** Whether a changed path fires the offer on its own. */
export const signalPathMatcher = (
  context: SignalPathContext,
  enforcementPaths: readonly string[] | undefined
): ((file: string) => boolean) => {
  const configured = globMatcher(specialistGlobs(context));
  const enforced = new Set(enforcementPaths);

  return (file) => configured(file) || enforced.has(file) || isMachinery(file);
};

/**
 * The path half of the offer, which needs no run: the changed paths that fire
 * it, undefined when the diff was unreadable, and a sentence for each input
 * that could not be read. The question before a run and the offer after one
 * both use it. `unlistedPaths` holds every changed path when the enforcement
 * list could not be read, since any of them may be on it.
 */
export const specialistPathSignal = (
  context: SignalPathContext
): {
  firedPaths: string[] | undefined;
  unlistedPaths: string[];
  unread: string[];
} => {
  const enforcementPaths = tryReadEnforcementPaths(context);
  const changed = changedPaths(context, `${context.base}...HEAD`);
  const firedPaths = changed?.filter(
    signalPathMatcher(context, enforcementPaths)
  );

  return {
    firedPaths,
    unlistedPaths: enforcementPaths === undefined ? (changed ?? []) : [],
    // An unread list fires: a changed path on it would otherwise go unoffered.
    unread: [
      ...(firedPaths === undefined ?
        ['the changed paths could not be read']
      : []),
      ...(enforcementPaths === undefined ?
        ['the enforcement list could not be read']
      : []),
    ],
  };
};

const pathReasons = (fired: readonly string[]): string[] => {
  const named = fired
    .slice(0, MAXIMUM_NAMED_PATHS)
    .map((file) => `${file} changed`);
  const more = fired.length - named.length;

  return more > 0 ? [...named, `${more} more signal paths changed`] : named;
};

// A Critical or Major the fix pass settled does not fire. A protected or
// recorded one is a leftover nobody repaired, so it counts as still open.
const resolvedOutcomes: ReadonlySet<Finding['outcome']> = new Set([
  'fixed',
  'refuted',
]);

/**
 * Whether a person's accept or the sibling record has settled `finding`, or
 * only a script's result can (`isSettledByCheck`): the specialist audit would
 * add nothing to any of them.
 */
export const isSettledOutsideRun = (
  context: FlowContext,
  finding: Finding
): boolean =>
  isSettledByCheck(finding) ||
  // An accept counts only once a flow settled the finding under it: one the fix
  // left open still needs the specialist audit's challenger to read the ruling.
  ((finding.outcome === 'recorded' || finding.outcome === 'scope-exceeded') &&
    isAcceptedFinding(settlingAccepts(context.state), finding)) ||
  (finding.outcome === 'recorded' &&
    (finding.isSibling === true || finding.source === 'sibling'));

// A requirement conflict the judge settled by the brief's quoted precedence
// needs no specialist audit either; a fixer's dispute the brief settled still
// does. A finding the security handling holds is never settled that way: it
// fires by its own count below.
const isUnresolvedSevere = (finding: Finding): boolean =>
  isCriticalOrMajor(finding) &&
  !resolvedOutcomes.has(finding.outcome) &&
  finding.isPrecedenceSettled !== true;

// `wiki/concepts/PR Merge Workflow.md` tells a finding's reason from a path's
// by this start, to ask again after a no: every finding reason keeps it, and no
// other reason takes it.
const FINDING_REASON_START = 'the review';

const findingReasons = (
  unresolved: readonly Finding[],
  security: number
): string[] => {
  const severe = unresolved.map(
    (finding) =>
      `${FINDING_REASON_START} left a ${finding.severity} unfixed (${finding.outcome}): ${publicName(finding)}`
  );

  // A security finding's detail stays in the local record.
  return security > 0 ?
      [
        ...severe,
        `${FINDING_REASON_START} raised ${security} security finding${security === 1 ? '' : 's'}`,
      ]
    : severe;
};

const countWhere = (
  findings: readonly Finding[],
  keep: (finding: Finding) => boolean
): number => findings.filter(keep).length;

/** Decides the offer from the branch's changed paths and the default review's findings. */
export const specialistAuditSignal = (
  context: FlowContext,
  findings: readonly Finding[]
): SpecialistAuditSignal => {
  const {firedPaths, unread} = specialistPathSignal(context);
  // One marked only by a security finding's words counts like any other finding.
  const runFindings = [...context.state.findings, ...findings];
  const held = new Set(
    findings.filter((finding) => isHeldAsSecurity(runFindings, finding))
  );
  const unresolved = findings.filter(
    (finding) =>
      !held.has(finding) &&
      isUnresolvedSevere(finding) &&
      !isSettledOutsideRun(context, finding)
  );
  const reasons = [
    ...pathReasons(firedPaths ?? []),
    ...unread,
    ...findingReasons(unresolved, held.size),
  ];

  return {
    findingCounts: {
      critical: countWhere(
        unresolved,
        (finding) => finding.severity === 'Critical'
      ),
      major: countWhere(unresolved, (finding) => finding.severity === 'Major'),
      security: held.size,
    },
    firedPaths,
    isFired: reasons.length > 0,
    reasons,
  };
};
