/** A branch with a clean record, in a real repository, and what changed since. */
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {followUpPlan, widenedRerun} from '../follow-up-flow.js';
import {planFollowUp} from '../follow-up.js';
import type {AuditRecord} from '../record.js';
import {recordDirectory} from '../record.js';
import {firstReviewRange} from '../scoped-review.js';
import {securitySeenName} from '../security-seen.js';
import {emptyAuditState} from '../state.js';
import type {FlowContext} from '../state.js';
import {planTier} from '../tier.js';
import type {PlanOptions, RunRoute, TierPlan} from '../tier.js';
import {effects, exemptWorld} from './exempt-world.js';
import type {ExemptWorld} from './exempt-world.js';

const DRIVER = '/main/.gaia/cli/gaia';

export const FEATURE = 'apps/web/app/feature.ts';

export const HOOK = '.claude/hooks/block-secrets-write.sh';

export type FollowUpWorld = {
  follow: (since: Since) => ReturnType<typeof planFollowUp>;
  remove: () => void;
  /** The normal rerun: as planned, then as the run takes it. */
  rerun: (since: Since) => {planned: TierPlan; taken: TierPlan};
  /** The diff the first review is handed, by the follow-up check or the rerun. */
  shown: (since: Since, by: 'follow-up' | 'rerun') => string;
  world: ExemptWorld;
};

export type Since = {
  context?: Partial<FlowContext>;
  /** A commit of the branch's own after the clean run, before the catch-up. */
  early?: Edit;
  /** What the base branch brings in, merged into the branch. */
  incoming?: Edit;
  /** The records of the runs after the clean one, by the head each read. */
  later?: (heads: {merged: string}) => Partial<AuditRecord>[];
  /** The commit of the branch's own after the clean run. */
  own?: Edit;
  record?: Partial<AuditRecord>;
  /** Settles a merge git cannot make by itself. */
  resolve?: Edit;
  route?: RunRoute;
  /** Leaves the mark of a security finding on the pull request. */
  seenSecurity?: boolean;
  /** A commit both the branch and the base branch start from. */
  shared?: Edit;
  /** Another file of the branch, there before the clean run. */
  work?: Edit;
};

type Edit = (world: ExemptWorld) => void;

export const writing =
  (file: string, text: string): Edit =>
  (world) => {
    world.put(file, text);
  };

/** The plan the first review runs under, by the follow-up check or the rerun. */
const planReview = (
  by: 'follow-up' | 'rerun',
  context: FlowContext,
  options: PlanOptions
): TierPlan => {
  if (by === 'rerun') {
    return widenedRerun(context, planTier(context, options));
  }

  const planned = planFollowUp(context, options);

  if (!planned.ok) throw new Error(planned.why);

  return followUpPlan(context, planned.followUp);
};

export const followUpWorld = (): FollowUpWorld => {
  const world = exemptWorld();
  const {base: firstBase, remove, root} = world;
  const mainRoot = path.join(path.dirname(root), 'main');
  const runFolder = path.join(mainRoot, 'run');
  const records = recordDirectory(mainRoot);

  const prepare = ({
    context = {},
    early,
    incoming,
    later,
    own,
    record = {},
    resolve,
    route = 'default',
    seenSecurity = false,
    shared,
    work,
  }: Since): [FlowContext, PlanOptions] => {
    rmSync(mainRoot, {force: true, recursive: true});
    mkdirSync(records, {recursive: true});
    mkdirSync(runFolder, {recursive: true});
    world.startOver();
    shared?.(world);

    const start = shared === undefined ? firstBase : world.commit();

    world.put(FEATURE, 'export const feature = 1;\n');
    work?.(world);

    const cleanHead = world.commit();
    let base = firstBase;
    let tip = cleanHead;

    if (early !== undefined) {
      early(world);
      tip = world.commit();
    }

    if (incoming !== undefined) {
      world.git('checkout', '-qf', '--detach', start);
      incoming(world);
      base = world.commit();
      world.git('checkout', '-qf', '--detach', tip);

      try {
        world.git('merge', '-q', '--no-edit', base);
      } catch (error) {
        if (resolve === undefined) throw error;

        resolve(world);
        world.commit();
      }
    }

    const merged = world.git('rev-parse', 'HEAD');

    if (own !== undefined) {
      own(world);
      world.commit();
    }

    const clean: AuditRecord = {
      audit_folder: '/f',
      base: firstBase,
      driver: DRIVER,
      findings: [],
      head: cleanHead,
      pr: 7,
      reason: 'clean',
      reviewed: true,
      reviewed_head: cleanHead,
      route: 'default',
      route_reason: 'one review',
      schema: 1,
      tier: 'full',
      verdict: 'clean',
      written_at: '2026-12-11T00:00:00.000Z',
      ...record,
    };

    for (const entry of [
      clean,
      ...(later?.({merged}) ?? []).map((overrides) => ({
        ...clean,
        written_at: '2026-12-12T00:00:00.000Z',
        ...overrides,
      })),
    ]) {
      writeFileSync(
        path.join(records, `record-${entry.head}.json`),
        JSON.stringify(entry)
      );
    }

    if (seenSecurity) {
      writeFileSync(path.join(records, securitySeenName(7)), '');
    }

    return [
      {
        auditFolder: runFolder,
        base,
        branch: 'feat/x',
        briefFile: '',
        call: async () => {
          throw new Error('a plan makes no model call');
        },
        effects,
        hasRequirements: false,
        isMaintainerRepo: false,
        isUnattendedAutonomy: false,
        machineryRoot: root,
        mainRoot,
        pr: 7,
        preAuditHead: world.git('rev-parse', 'HEAD'),
        root,
        runFolder,
        state: emptyAuditState(),
        temporaryRoot: runFolder,
        ...context,
      },
      {driver: DRIVER, route},
    ];
  };

  const rerun = (since: Since): {planned: TierPlan; taken: TierPlan} => {
    const [context, options] = prepare(since);
    const planned = planTier(context, options);

    return {planned, taken: widenedRerun(context, planned)};
  };

  const shown = (since: Since, by: 'follow-up' | 'rerun'): string => {
    const [context, options] = prepare(since);

    context.state.tier = planReview(by, context, options);

    const {scope} = firstReviewRange(context, {isSpecialist: false});

    return readFileSync(scope?.contextFile ?? '', 'utf8');
  };

  return {
    follow: (since) => planFollowUp(...prepare(since)),
    remove,
    rerun,
    shown,
    world,
  };
};
