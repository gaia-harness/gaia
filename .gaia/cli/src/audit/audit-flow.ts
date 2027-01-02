/**
 * The flow `gaia audit run` runs after preflight: the brief, then the flow
 * `selectFlow` picks, unless a person's accepts end the run before either, or a
 * follow-up check (`follow-up.ts`) settles what changed since a clean run.
 */
import {isRecorderChanged} from './accept-recorder.js';
import {settlingAccepts} from './accept-settle.js';
import {
  acceptedPark,
  acceptRulings,
  didParkRunEveryStage,
  earlierAccepts,
  readAccepts,
} from './accept.js';
import type {Acceptance} from './accept.js';
import {runStagesAfterAcceptedPark} from './accepted-park-stages.js';
import {authoredLines} from './authored-lines.js';
import {buildBrief} from './brief.js';
import {runDefaultFlow} from './default-flow.js';
import {releaseExcluded} from './fix-exclude.js';
import {runKeepingPlaywrightOwed} from './fix-final-gate.js';
import {widenedRerun} from './follow-up-flow.js';
import {
  carryBreaksOnce,
  findFollowUp,
  isSettledByReview,
  isSettledWithoutReview,
  logTier,
} from './follow-up-run.js';
import {settleCarriedLeftovers} from './leftover-settle.js';
import {unacceptedAuthored} from './minor-rubric.js';
import {
  isKeptDeferred,
  isParkWordingUnread,
  parkedDescriptionFindings,
  parkedLeftovers,
  parkedMinors,
  parkedRecordedMajors,
  parkedWithheldDeferred,
} from './parked-minors.js';
import {runProseTier} from './prose-tier.js';
import {runRoute} from './run-route.js';
import {runFlow} from './run.js';
import type {FlowContext} from './state.js';
import {appendEvent} from './state.js';
import {isMaintainerRepository} from './step-helpers.js';
import {owedCommit} from './suite-owed.js';
import {requireOwedSuite} from './suite.js';
import {wholeBranchPlan} from './tier-wiki.js';
import {planTier} from './tier.js';
import type {TierPlan} from './tier.js';
import {requireReadTests, routeBeforeCalls} from './unread-tests.js';
import type {AuditFlow} from './index.js';

/**
 * The flow a run takes: the stages an accepted park cut short, else the prose
 * tier, else the specialist route under `--specialist`, or the default flow.
 */
export const selectFlow = ({
  isAcceptedPark,
  isSpecialist,
  tier,
}: {
  isAcceptedPark: boolean;
  isSpecialist: boolean;
  tier: TierPlan['tier'] | undefined;
}): ((context: FlowContext) => Promise<void>) => {
  if (isAcceptedPark) return runStagesAfterAcceptedPark;

  if (tier === 'prose') return runProseTier;

  return isSpecialist ? runFlow : runDefaultFlow;
};

export const auditFlow: AuditFlow = async (session) => {
  const {
    call,
    effects,
    options,
    preflight,
    stage,
    startStep,
    state,
    temporaryRoot,
    threads,
  } = session;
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

  // These two are for every way this run can end clean, the accepted park's
  // below included.
  const suiteContext = {
    auditFolder: preflight.auditFolder,
    effects,
    mainRoot: options.mainRoot,
    pr: options.pr,
    root: options.root,
    stage,
    startStep,
    state,
  };

  const routeContext = {
    auditFolder: preflight.auditFolder,
    effects,
    machineryRoot: preflight.machineryRoot,
    root: options.root,
    runFolder: preflight.runFolder,
    state,
  };

  state.owedSuiteCommit = owedCommit(suiteContext);
  state.isAcceptUnavailable = isRecorderChanged(roots, preflight.preAuditHead);

  // After a park with `isEveryStageRun` set, preflight decides whether an accept
  // ends the run, and only then holds every required check to have passed. An
  // accept recorded after that read settles nothing here, so the run audits again.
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
  // finding accepted by a person. After a park with `isEveryStageRun` set there
  // is nothing to judge again, so no model call; after any other, the later
  // stages run.
  if (accepted !== undefined) {
    // Every accept on this head, so one an earlier park of it collected still
    // reaches the record and the summary.
    state.accepted = readAccepts(acceptContext, preflight.preAuditHead);
    appendEvent(effects, preflight.auditFolder, {
      count: accepted.length,
      kind: 'accepted-park',
    });

    if (didParkRunEveryStage(acceptContext)) {
      state.routeReason =
        'a person accepted every finding the last park stopped on';

      // No flow context exists without a brief; the record read takes only these
      // fields.
      const parked = {
        effects,
        mainRoot: options.mainRoot,
        pr: options.pr,
        preAuditHead: preflight.preAuditHead,
      };

      state.withheldDeferred = parkedWithheldDeferred(parked);

      // The parked run's Minors, and the Critical and Major ones it recorded,
      // are still in the code, so the clean record and summary keep them, less
      // a deferred one a person's accept settles at this head.
      // Every head's accepts, as a rerun that reads them as rulings carries
      // them, so the summary keeps an earlier head's kept findings too.
      state.headAccepts = state.accepted;
      state.everyAccept = withEarlierAccepts(state.accepted);

      const carried = parkedMinors(parked);
      const isAuthored = authoredLines({...roots, state});

      state.findings.push(
        ...carried.filter(isKeptDeferred(state)).map((finding) => ({
          ...finding,
          isAuthored: isAuthored(finding),
          isCarriedIn: true,
        })),
        ...parkedDescriptionFindings(parked).map((finding) => ({
          ...finding,
          isCarriedIn: true,
        }))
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
        }
      );
      // No stage runs to raise the parked run's other leftovers again, and
      // this run's summary replaces the parked run's as the newest, so they come
      // from its record.
      state.leftovers.push(...parkedLeftovers(parked));
      requireReadTests(routeContext);
      await requireOwedSuite(suiteContext);

      return;
    }

    // Before the brief, which can stop the run: this run's record replaces the
    // park's, so it must say the check is still owed.
    if (
      isParkWordingUnread({
        ...acceptContext,
        preAuditHead: preflight.preAuditHead,
      })
    ) {
      state.tier = wholeBranchPlan(preflight.base, {
        reason: 'the accepted park came before the wording check',
      });
    }
  }

  // This head's own accepts are rulings too: they did not end the run above,
  // and a person's ruling still binds the judging, except a security accept,
  // which `acceptRulings` drops. When no accept can count, they are read only to
  // keep a security one's words out of the summary.
  if (state.isAcceptUnavailable) {
    state.withheldAccepts = withEarlierAccepts(
      readAccepts(acceptContext, preflight.preAuditHead)
    );
  } else {
    state.headAccepts = readAccepts(acceptContext, preflight.preAuditHead);
    state.everyAccept = withEarlierAccepts(state.headAccepts);
  }

  const rulings = acceptRulings(state.everyAccept ?? []);

  routeBeforeCalls(routeContext);

  // What the flow reads of a run whose brief is not built yet.
  const unbriefed: FlowContext = {
    ...roots,
    auditFolder: preflight.auditFolder,
    branch: preflight.branch,
    briefFile: '',
    call,
    hasRequirements: false,
    isMaintainerRepo: isMaintainerRepository(roots),
    isUnacceptedAuthored: unacceptedAuthored(
      {state},
      authoredLines({...roots, state})
    ),
    isUnattendedAutonomy: state.isUnattendedAutonomy,
    isWordingAsked: options.isWordingAsked === true,
    mainRoot: options.mainRoot,
    pr: options.pr,
    preAuditHead: preflight.preAuditHead,
    runFolder: preflight.runFolder,
    stage,
    startStep,
    state,
    syncThreads: async () => threads.sync(effects),
    temporaryRoot,
  };
  const planOptions = {
    driver: options.recordedDriver ?? options.driver,
    route: runRoute(options),
  };

  // What every run that gets past its flow still has to pass.
  const finish = async (): Promise<void> => {
    requireReadTests(routeContext);
    await requireOwedSuite(suiteContext);
  };
  const followUp =
    accepted === undefined ? findFollowUp(unbriefed, planOptions) : undefined;

  // Before the brief, whose distiller is a model call.
  if (await isSettledWithoutReview(unbriefed, {finish, followUp})) return;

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
  // The summary names little of what the brief was built from, so the
  // run's own log keeps it all.
  appendEvent(effects, preflight.auditFolder, {
    kind: 'brief-sources',
    ...brief.sources,
  });

  const context: FlowContext = {
    ...unbriefed,
    approvedFile: brief.approvedFile,
    briefFile: brief.briefFile,
    ...(brief.descriptionFile === undefined ?
      {}
    : {descriptionFile: brief.descriptionFile}),
    designChoicesFile: brief.designChoicesFile,
    hasRequirements: brief.requirements.length > 0 || rulings.length > 0,
  };

  if (await isSettledByReview(context, {finish, followUp})) return;

  // The rerun after an accepted park runs the stages it cut short in full, a
  // wording check of the whole branch, planned above, included.
  if (accepted === undefined) {
    state.tier = widenedRerun(context, planTier(context, planOptions));
    carryBreaksOnce(context);
  }

  logTier(context);

  const flow = selectFlow({
    isAcceptedPark: accepted !== undefined,
    isSpecialist: options.isSpecialist,
    tier: state.tier?.tier,
  });

  try {
    await runKeepingPlaywrightOwed(context, flow);
    await finish();
  } finally {
    releaseExcluded(context);
  }
};
