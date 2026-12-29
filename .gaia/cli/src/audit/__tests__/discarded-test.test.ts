import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runDefaultFlow} from '../default-flow.js';
import {findingsPark} from '../discarded-test.js';
import {runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  proveNothing,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

const behaviors = [{behavior: 'only owners read', kind: 'access'}];
const testFile = 'apps/web/app/routes/x.test.ts';
const PARKED = findingsPark(
  new AuditStop(
    'parked',
    'an abandoned fix discarded a failing security test (recorded locally)'
  )
);

// Round 1 holds its security test out and is abandoned at the gate; round 2
// retries the same finding, with or without a security test of its own.
const retryAfterAbandon = async (isRetryProven: boolean) => {
  const world = newWorld({gate: {unit: [1, 1]}, securityRuns: [1, 1]});
  const effects = worldEffects(world);

  effects.files.set('/tree/apps/web/package.json', '{}');

  const written = writer(world, effects, {file: testFile, status: 'written'});
  const {call} = scriptedCalls([
    fixer(world, effects, {behaviors}),
    written,
    fixer(world, effects),
    fixer(world, effects),
    fixer(world, effects, isRetryProven ? {behaviors} : {}),
    ...(isRetryProven ? [written] : []),
  ]);
  const context = flowContext(effects, call);
  const target = finding();

  await runFix(context, 'round-1', [target]);
  const retry = await runFix(context, 'round-2', [target]);

  expect(retry.isCommitted).toBe(true);
  expect(target.outcome).toBe('fixed');

  // The reviews that would settle the other findings are not run here.
  for (const entry of context.state.findings) {
    if (entry.outcome === 'open') entry.outcome = 'fixed';
  }

  return context;
};

type LaterFix = {
  /** Ids of the findings the later fix repairs; defaults to its targets. */
  fixed?: string[];
  isCommitted: boolean;
  targets: string[];
  /** How each of the later fix's own security tests ends, in order. */
  tests: ('passing' | 'red')[];
};

// Round 1 holds its failing security test out and is abandoned at the gate.
// Round 2, when the case has one, is the later fix.
const auditAfterAbandon = async (
  abandoned: string[],
  later: LaterFix | undefined
) => {
  const tests = later?.tests ?? [];
  const isLaterAbandoned = later?.isCommitted === false;
  const world = newWorld({
    gate: {unit: isLaterAbandoned ? [1, 1, 1, 1] : [1, 1]},
    securityRuns: [
      1,
      1,
      ...tests.flatMap((result) => (result === 'red' ? [1, 1] : [0])),
    ],
  });
  const effects = worldEffects(world);

  effects.files.set('/tree/apps/web/package.json', '{}');

  const written = (name: string) =>
    writer(world, effects, {
      file: `apps/web/app/routes/${name}.test.ts`,
      status: 'written',
    });
  const laterFixer = fixer(world, effects, {
    behaviors: tests.map(() => behaviors[0]!),
    entries: (later?.fixed ?? later?.targets ?? []).map((id) => ({
      changed_paths: ['src/a.ts'],
      disposition: 'fixed',
      finding_class: `defect/${id}`,
    })),
  });
  const {call} = scriptedCalls([
    fixer(world, effects, {behaviors}),
    written('abandoned'),
    fixer(world, effects),
    fixer(world, effects),
    ...(later === undefined ?
      []
    : [
        laterFixer,
        ...tests.flatMap((result, index) =>
          result === 'red' ?
            [written(`later-${index}`), laterFixer]
          : [written(`later-${index}`)]
        ),
        ...(isLaterAbandoned ? [laterFixer] : []),
      ]),
  ]);
  const context = flowContext(effects, call);
  const targets = new Map(
    [...abandoned, ...(later?.targets ?? [])].map((id) => [id, finding({id})])
  );
  const pick = (ids: string[]) => ids.map((id) => targets.get(id)!);
  const first = await runFix(context, 'round-1', pick(abandoned));

  expect(first.isCommitted).toBe(false);

  if (later !== undefined) {
    const retry = await runFix(context, 'round-2', pick(later.targets));

    expect(retry.isCommitted).toBe(later.isCommitted);
  }

  // Every scripted security test ran, so each case drove what it names.
  expect(world.securityRuns).toEqual([]);

  // The reviews that would settle the open findings are not run here, so the
  // discarded test is the one thing left that can refuse a clean end.
  for (const entry of context.state.findings) {
    if (entry.outcome === 'open') entry.outcome = 'fixed';
  }

  return context;
};

const one = ['review#1'];
const both = ['review#1', 'review#2'];

describe('a discarded security test', () => {
  test.each<[string, string[], LaterFix | undefined]>([
    ['no later fix', one, undefined],
    [
      'a later fix with no security test',
      one,
      {isCommitted: true, targets: one, tests: []},
    ],
    [
      'a later fix whose security test still fails',
      one,
      {isCommitted: true, targets: one, tests: ['red']},
    ],
    [
      'a later fix with one passing and one failing security test',
      one,
      {isCommitted: true, targets: one, tests: ['passing', 'red']},
    ],
    [
      'a later fix with a passing security test that is not committed',
      one,
      {isCommitted: false, targets: one, tests: ['passing']},
    ],
    [
      'a later fix of a different finding',
      one,
      {isCommitted: true, targets: ['review#2'], tests: ['passing']},
    ],
    [
      'a later fix that targets only some of the findings',
      both,
      {isCommitted: true, targets: one, tests: ['passing']},
    ],
    [
      'a later fix that repairs only some of the findings',
      both,
      {fixed: one, isCommitted: true, targets: both, tests: ['passing']},
    ],
  ])('refuses a clean end after %s', async (_name, abandoned, later) => {
    const context = await auditAfterAbandon(abandoned, later);

    expect(() => {
      settleLeftovers(context);
    }).toThrow(PARKED);
  });

  test.each<[string, string[]]>([
    ['one finding', one],
    ['two findings', both],
  ])(
    'ends clean once a later committed fix of the same %s passes its security test',
    async (_name, ids) => {
      const context = await auditAfterAbandon(ids, {
        isCommitted: true,
        targets: ids,
        tests: ['passing'],
      });

      expect(() => {
        settleLeftovers(context);
      }).not.toThrow();
    }
  );

  test('no longer parks once a later fix of the same finding passes a security test', async () => {
    const context = await retryAfterAbandon(true);

    expect(() => {
      settleLeftovers(context);
    }).not.toThrow();
  });

  test('still parks when the later fix wrote no security test', async () => {
    const context = await retryAfterAbandon(false);

    expect(() => {
      settleLeftovers(context);
    }).toThrow(PARKED);
  });

  test('parks the default audit before the final gate, worthiness and CI', async () => {
    const context = flowContext(
      worldEffects(newWorld()),
      scriptedCalls([]).call
    );
    const ran: string[] = [];
    const stopped = runDefaultFlow(context, {
      challengeFindings: async () => {},
      checkDirection: async () => {},
      isProtectedPath: () => false,
      recordPreexisting: proveNothing,
      repairFinalGate: async () => {
        ran.push('final gate');

        return {after: 'c', before: 'c', heldOut: [], isCommitted: false};
      },
      runFix: async () => {
        context.state.findings.push(
          finding({discardedTestTargets: ['review#1'], outcome: 'recorded'})
        );

        return {after: 'c', before: 'c', heldOut: [], isCommitted: false};
      },
      runProseCheck: async () => {},
      runReview: async () => [finding()],
      runSpecialistFlow: async () => {},
      runWorthiness: async () => {
        ran.push('worthiness');
      },
      specialistAuditSignal: () => ({
        findingCounts: {critical: 0, major: 0, security: 0},
        firedPaths: [],
        isFired: false,
        reasons: [],
      }),
      waitForCi: async () => {
        ran.push('ci');

        return {kind: 'green'};
      },
    });

    await expect(stopped).rejects.toEqual(PARKED);
    expect(ran).toEqual([]);
  });
});

describe('a fix stopped by an interrupt after its security test was written', () => {
  test.each([
    ['an interrupt', new AuditStop('interrupted', 'interrupted by SIGINT')],
    [
      'a rate limit',
      new AuditStop('interrupted', 'the fixer hit a rate limit'),
    ],
  ])('%s leaves no claim to the discarded test', async (_title, stop) => {
    // The first behavior's test passes at once and is claimed; the second
    // behavior's writer call stops.
    const world = newWorld({securityRuns: [0]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [
          ...behaviors,
          {behavior: 'only admins delete', kind: 'access'},
        ],
      }),
      writer(world, effects, {file: testFile, status: 'written'}),
      () => {
        throw stop;
      },
    ]);
    const context = flowContext(effects, call);

    await expect(runFix(context, 'round-1', [finding()])).rejects.toBe(stop);
    expect(specs).toHaveLength(3);
    expect(context.state.securityTests).toEqual([]);
  });
});
