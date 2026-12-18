/**
 * The flow `gaia audit run` runs after preflight: the brief, then the default
 * flow, or with `--specialist` the specialist flow's bounded review, fix,
 * gates and CI wait.
 */
import path from 'node:path';
import {MAINTAINER_MARKER_PATH} from '../fitness/rules/line-limit.js';
import {settlingAccepts} from './accept-settle.js';
import {
  acceptedPark,
  acceptRulings,
  didParkRunEveryStage,
  earlierAccepts,
  isRecorderChanged,
  readAccepts,
} from './accept.js';
import type {Acceptance} from './accept.js';
import {runStagesAfterAcceptedPark} from './accepted-park-stages.js';
import {authoredLines} from './authored-lines.js';
import {buildBrief} from './brief.js';
import {runDefaultFlow} from './default-flow.js';
import {releaseExcluded} from './fix-exclude.js';
import {settleCarriedLeftovers} from './leftover-settle.js';
import {runLoopFlow, runLoopStagesAfterAcceptedPark} from './loop-flow.js';
import {unacceptedAuthored} from './minor-rubric.js';
import {
  isKeptDeferred,
  parkedDescriptionFindings,
  parkedLeftovers,
  parkedMinors,
  parkedRecordedMajors,
  parkedRoute,
} from './parked-minors.js';
import {runProseTier} from './prose-tier.js';
import {runRoute} from './run-route.js';
import {runFlow} from './run.js';
import type {FlowContext} from './state.js';
import {appendEvent} from './state.js';
import {git} from './step-helpers.js';
import {planTier} from './tier.js';
import type {TierPlan} from './tier.js';
import type {AuditFlow} from './index.js';

// Read at the merge base, like the rest of the machinery: a branch that
// deleted the marker would otherwise audit itself without the maintainer
// checklists and gate steps.
const isMaintainerRepository = (
  context: Pick<FlowContext, 'base' | 'effects' | 'root'>
): boolean =>
  git(context, 'cat-file', '-e', `${context.base}:${MAINTAINER_MARKER_PATH}`)
    .exitCode === 0;

/**
 * The autonomy switch's state and whether the session is headless, from one
 * probe: a fix records protected paths only when both hold, while a park
 * comments on the PR when either does, since then no person reads the
 * session.
 */
const autonomyFacts = (
  context: Pick<FlowContext, 'effects' | 'machineryRoot' | 'root'>
): {isActive: boolean; isHeadless: boolean} => {
  const probe = context.effects.run(
    'bash',
    [
      '-c',
      '. "$1" || exit 1; autonomy_active "$2" && printf active; autonomy_session_headless && printf " headless"; exit 0',
      'autonomy',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      context.root,
    ],
    {cwd: context.root}
  );
  const words = probe.exitCode === 0 ? probe.stdout.split(' ') : [];

  return {
    isActive: words.includes('active'),
    isHeadless: words.includes('headless'),
  };
};

/**
 * The flow a run takes: the stages an accepted park cut short, else the prose
 * tier, else the full loop under `--loop`, the specialist route under
 * `--specialist`, or the default flow.
 */
export const selectFlow = ({
  isAcceptedPark,
  isLoop,
  isSpecialist,
  tier,
}: {
  isAcceptedPark: boolean;
  isLoop: boolean;
  isSpecialist: boolean;
  tier: TierPlan['tier'] | undefined;
}): ((context: FlowContext) => Promise<void>) => {
  if (isAcceptedPark) {
    return isLoop ? runLoopStagesAfterAcceptedPark : runStagesAfterAcceptedPark;
  }

  if (tier === 'prose') return runProseTier;

  if (isLoop) return runLoopFlow;

  return isSpecialist ? runFlow : runDefaultFlow;
};

/** Builds the brief and the flow context, then runs the default flow, the specialist flow or the full loop. */
export const auditFlow: AuditFlow = async (session) => {
  const {call, effects, options, preflight, stage, state, temporaryRoot} =
    session;
  const roots = {
    base: preflight.base,
    effects,
    machineryRoot: preflight.machineryRoot,
    root: options.root,
  };
  const acceptContext = {effects, mainRoot: options.mainRoot, pr: options.pr};
  // This head's accepts with every earlier head's, which bind its judging.
  const withEarlierAccepts = (
    headAccepts: readonly Acceptance[]
  ): Acceptance[] => [
    ...earlierAccepts(acceptContext, preflight.preAuditHead),
    ...headAccepts,
  ];

  const autonomy = autonomyFacts(roots);

  state.isUnattended = autonomy.isActive || autonomy.isHeadless;

  state.isAcceptUnavailable = isRecorderChanged(roots, preflight.preAuditHead);

  // After a park that ran every stage, preflight decides whether an accept ends
  // the run: one recorded since its read had no required check held to have a run,
  // so it settles nothing here and the run audits again.
  const accepted =
    (
      state.isAcceptUnavailable ||
      (!preflight.isEndedByAccept && didParkRunEveryStage(acceptContext))
    ) ?
      undefined
    : acceptedPark(
        {...acceptContext, base: preflight.base},
        preflight.preAuditHead
      );

  // The same head and merge base the last run parked on, every stopping
  // finding accepted by a person. After a park that ran every stage there is
  // nothing to judge again, so no model call; a park that cut stages short
  // still owes them.
  if (accepted !== undefined) {
    // Every accept on this head, so one an earlier park of it collected still
    // reaches the record and the comment.
    state.accepted = readAccepts(acceptContext, preflight.preAuditHead);
    appendEvent(effects, preflight.auditFolder, {
      count: accepted.length,
      kind: 'accepted-park',
    });

    if (didParkRunEveryStage(acceptContext)) {
      state.routeReason =
        'a person accepted every finding the last park stopped on';
      // The parked run's Minors, and the Critical and Major ones it recorded,
      // are still in the code, so the clean record and comment keep them, less
      // a deferred one a person's accept settles at this head. No flow context exists without a brief; the record read
      // takes only these fields.
      const parked = {
        effects,
        mainRoot: options.mainRoot,
        pr: options.pr,
        preAuditHead: preflight.preAuditHead,
      };
      // Every head's accepts, as a rerun that reads them as rulings carries
      // them, so the comment keeps an earlier head's kept findings too.
      state.headAccepts = state.accepted;
      state.everyAccept = withEarlierAccepts(state.accepted);

      const carried = parkedMinors(parked, {isOutcomeKept: true});
      const isAuthored = authoredLines({...roots, state});

      // A parked full loop's Minors settle by the loop rubric; the route goes
      // into the record this run writes, so a retry after a failed publish
      // reads it back.
      if (parkedRoute(parked) === 'loop') state.route = 'loop';

      state.findings.push(
        ...carried
          .filter(isKeptDeferred(state))
          .map((finding) => ({...finding, isAuthored: isAuthored(finding)})),
        ...parkedDescriptionFindings(parked)
      );
      settleCarriedLeftovers(
        state,
        [
          ...carried.filter((finding) => finding.outcome !== 'deferred'),
          ...parkedRecordedMajors(parked, state),
        ],
        {
          accepts: settlingAccepts(state),
          isAuthored,
          isLoop: state.route === 'loop',
        }
      );
      // No stage runs to raise the parked run's other leftovers again, and
      // the comment is edited in place, so they come from its record.
      state.leftovers.push(...parkedLeftovers(parked));

      return;
    }
  }

  // This head's own accepts are rulings too: they did not end the run above,
  // and a person's ruling still binds the judging, except a security accept,
  // which `acceptRulings` drops.
  if (!state.isAcceptUnavailable) {
    state.headAccepts = readAccepts(acceptContext, preflight.preAuditHead);
    state.everyAccept = withEarlierAccepts(state.headAccepts);
  }

  const rulings = acceptRulings(state.everyAccept ?? []);

  // The distiller's own stop is a failed distillation; a rate limit is an
  // interruption, a tree change parks for its own reason, and a plain error is
  // a driver fault.
  const brief = await buildBrief(
    {
      auditFolder: preflight.auditFolder,
      effects,
      machineryRoot: preflight.machineryRoot,
      mainRoot: options.mainRoot,
      pr: options.pr,
      root: options.root,
      rulings,
      runFolder: preflight.runFolder,
    },
    call
  );

  state.requirements = brief.requirements;
  state.sources = brief.sources;
  // The summary comment names only the closing issues not used and the cut
  // input, so the run's own log keeps the rest of what the brief was built from.
  appendEvent(effects, preflight.auditFolder, {
    kind: 'brief-sources',
    ...brief.sources,
  });

  const context: FlowContext = {
    ...roots,
    approvedFile: brief.approvedFile,
    auditFolder: preflight.auditFolder,
    briefFile: brief.briefFile,
    call,
    designChoicesFile: brief.designChoicesFile,
    hasRequirements: brief.requirements.length > 0 || rulings.length > 0,
    isMaintainerRepo: isMaintainerRepository(roots),
    isUnacceptedAuthored: unacceptedAuthored(
      {state},
      authoredLines({...roots, state})
    ),
    isUnattendedAutonomy: autonomy.isActive && autonomy.isHeadless,
    mainRoot: options.mainRoot,
    pr: options.pr,
    preAuditHead: preflight.preAuditHead,
    runFolder: preflight.runFolder,
    stage,
    state,
    temporaryRoot,
  };

  // The rerun after an accepted park runs the stages it cut short in full.
  if (accepted === undefined) {
    state.tier = planTier(context, {
      driver: options.recordedDriver ?? options.driver,
      route: runRoute(options),
    });
  }

  // The tier is on a stage event: the start event is written before the brief
  // and the plan exist.
  appendEvent(effects, preflight.auditFolder, {
    kind: 'stage',
    reason: state.tier?.reason ?? 'the stages an accepted park cut short',
    stage: 'tier',
    tier: state.tier?.tier ?? 'full',
    ...(state.tier === undefined || state.tier.tier === 'full' ?
      {}
    : {ancestor: state.tier.ancestor}),
  });

  const flow = selectFlow({
    isAcceptedPark: accepted !== undefined,
    isLoop: options.isLoop,
    isSpecialist: options.isSpecialist,
    tier: state.tier?.tier,
  });

  try {
    await flow(context);
  } finally {
    releaseExcluded(context);
  }
};
