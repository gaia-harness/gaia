/**
 * A default or light run on a real repository whose fixes really commit, so
 * what each review of the audit's own fix reads is git's answer. Only that
 * review is real; its model's replies, and every other step, are scripted.
 */
import {expect} from 'vitest';
import path from 'node:path';
import {AuditStop} from '../audit-stop.js';
import {runDefaultFlow} from '../default-flow.js';
import type {FixOutcome} from '../fix.js';
import type {JudgeRuling} from '../judge.js';
import {recordDirectory} from '../record.js';
import type {AuditRecord} from '../record.js';
import {runReview} from '../run-review.js';
import {runFlow} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import type {Spec} from './challenge-fixtures.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import type {AuditWorld} from './fix-review-world.js';
import {auditWorld} from './fix-review-world.js';
import {scriptedCalls} from './fix-world.js';
import {write} from './gate-manifest-repo.js';
import type {ScriptedCi} from './run-harness.js';
import {harness as lightHarness, raise} from './run-harness.js';

export type Route = 'default' | 'light';

/** The source file the first review's finding is in and the first fix edits. */
export const SOURCE = '.gaia/cli/src/a.ts';

/** One finding as a review's reply writes it. */
export const reported = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  category: 'defect',
  failure_scenario: 'the list loses its last row',
  file: SOURCE,
  line: 1,
  severity: 'Minor',
  summary: 'the last row is gone',
  ...overrides,
});

/** A break: it worked before the audit's fix and no longer does. */
export const broken = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => reported({worked_before: true, ...overrides});

export type OwnFixRun = {
  context: FlowContext;
  /** The `maximumRepairs` each final gate was given. */
  gateLimits: (number | undefined)[];
  /** The fixes, test checks and CI waits, in order. */
  log: string[];
  run: () => Promise<void>;
  /** The model calls: only the reviews of the audit's own fixes make one. */
  specs: Spec[];
  world: AuditWorld;
};

type OwnFixScript = {
  /** A wait that `parks` throws the CI wait's own park. */
  ci?: (ScriptedCi | {kind: 'parks'})[];
  /** What each fix writes, in order; `undefined` commits nothing, and past the last each edits `SOURCE`. */
  edits?: (((world: AuditWorld) => void) | undefined)[];
  /** What the first review raises. */
  findings?: Partial<Finding>[];
  /** What the final gate's repair writes; it needs none when absent. */
  gateRepair?: (world: AuditWorld) => void;
  /** Findings each fix holds out for the judge, by its label. */
  heldOut?: Record<string, Partial<Finding>[]>;
  /** What the light route's judge rules, by finding id; refute when absent. */
  judge?: Record<string, Partial<JudgeRuling>>;
  /** How each fix leaves what it was given, by its label; fixed when absent. */
  leaves?: Record<string, Partial<Finding>>;
  /** Each fix review's reply, in order. */
  reviews?: Record<string, unknown>[][];
  route?: Route;
};

export const ownFixRun = ({
  ci = [],
  edits = [],
  findings = [{severity: 'Minor'}],
  gateRepair,
  heldOut = {},
  judge,
  leaves = {},
  reviews = [],
  route = 'default',
}: OwnFixScript): OwnFixRun => {
  const world = auditWorld();
  const log: string[] = [];
  const gateLimits: (number | undefined)[] = [];
  const {call, specs} = scriptedCalls(
    reviews.map((entries) => () => ({result: JSON.stringify(entries)}))
  );
  const waits = [...ci];
  let fixes = 0;
  const flow =
    route === 'default' ? defaultHarness({}) : lightHarness({judge, route});
  const {context} = flow;

  Object.assign(context, {
    ...world.context,
    call,
    mainRoot: path.join(world.root, '..', 'main'),
    state: context.state,
  });
  world.context.state = context.state;

  const commitFix = (
    edit: ((world: AuditWorld) => void) | undefined
  ): FixOutcome => {
    if (edit === undefined) {
      const head = context.effects
        .run('git', ['-C', context.root, 'rev-parse', 'HEAD'])
        .stdout.trim();

      return {after: head, before: head, heldOut: [], isCommitted: false};
    }

    const span = world.fix(() => {
      edit(world);
    });

    return {...span, heldOut: [], isCommitted: true};
  };

  const steps = {
    // Records the limit and repairs whatever it says, so a test can also reach
    // a gate repair the real one would not make.
    repairFinalGate: async (_context: FlowContext, maximumRepairs?: number) => {
      gateLimits.push(maximumRepairs);

      return commitFix(gateRepair);
    },
    runFix: async (
      _context: FlowContext,
      label: string,
      targets: readonly Finding[]
    ) => {
      log.push(`fix ${label} ${targets.map(({id}) => id).join(',')}`);

      for (const target of targets) {
        target.notes.push('dispute: the fixer says it is all good now');
        Object.assign(target, {outcome: 'fixed', ...leaves[label]});
      }

      if (targets.length === 0) return commitFix(undefined);

      fixes += 1;

      const committed = commitFix(
        fixes <= edits.length ?
          edits[fixes - 1]
        : () => {
            write(world.root, SOURCE, `const a = ${fixes + 1};\n`);
          }
      );

      return {
        ...committed,
        heldOut: raise(context, `${label}-held`, heldOut[label] ?? []),
      };
    },
    runReview: async (
      ...[reading, reviewCall, range]: Parameters<typeof runReview>
    ) =>
      reviewCall.isOwnFix === true ?
        runReview(reading, reviewCall, range)
      : raise(
          context,
          reviewCall.step,
          findings.map((partial) => ({file: SOURCE, line: 1, ...partial}))
        ),
    runWorthiness: async () => {
      log.push('worthiness');
    },
    waitForCi: async () => {
      log.push('ci');

      const next = waits.shift() ?? {kind: 'green' as const};

      if (next.kind === 'parks') {
        throw new AuditStop('parked', 'required checks fail on the base too');
      }

      return next.kind === 'green' ?
          next
        : {findings: raise(context, 'ci', next.findings), kind: next.kind};
    },
  };

  return {
    context,
    gateLimits,
    log,
    run: async () =>
      route === 'default' ?
        runDefaultFlow(context, {...defaultHarness({}).steps, ...steps})
      : runFlow(context, {...lightHarness({judge, route}).steps, ...steps}),
    specs,
    world,
  };
};

/** A break of the audit's own fix, as an earlier run's record holds it. */
export const BROKEN = {
  file: SOURCE,
  fix_break: true as const,
  id: 'own-fix-review-1#1',
  line: 1,
  outcome: 'recorded' as const,
  severity: 'Minor' as const,
  summary: 'the last row is gone',
};

/** Writes a parked run's record for `head`, holding `BROKEN` unless overridden. */
export const recordAt = (
  {context}: OwnFixRun,
  head: string,
  overrides: Partial<AuditRecord> = {}
): void => {
  write(
    recordDirectory(context.mainRoot),
    `record-${head}.json`,
    JSON.stringify({
      audit_folder: '/f',
      base: context.base,
      driver: '/d',
      findings: [BROKEN],
      head,
      pr: context.pr,
      reason: 'still broken',
      reviewed: true,
      reviewed_head: head,
      route: 'default',
      route_reason: 'one review',
      schema: 1,
      tier: 'full',
      verdict: 'parked',
      written_at: '2026-12-11T00:00:00.000Z',
      ...overrides,
    })
  );
};

/** A CI wait that finds one new failure. */
export const RED: ScriptedCi = {
  findings: [{summary: 'check x fails'}],
  kind: 'new-failures',
};

export const fixesOf = ({log}: OwnFixRun): string[] =>
  log.filter((line) => line.startsWith('fix '));

export const byText = ({context}: OwnFixRun, summary: string) =>
  context.state.findings.find((entry) => entry.summary === summary);

/** What a run that parks for `reason` rejects with. */
export const parkedOn = (reason: RegExp) => ({
  message: expect.stringMatching(reason) as string,
  verdict: 'parked',
});
