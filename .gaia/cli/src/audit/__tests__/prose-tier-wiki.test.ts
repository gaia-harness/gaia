import {describe, expect, test} from 'vitest';
import {AuditStop, explainedPark} from '../audit-stop.js';
import type {FlowSteps} from '../flow-steps.js';
import {proseSummary} from '../prose-summary.js';
import {runProseTier} from '../prose-tier.js';
import type {Finding, FlowContext} from '../state.js';
import {PROSE_SOURCE} from '../state.js';
import type {NarrowPlan} from '../tier.js';
import {finding} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {flowContext, proveNothing} from './fix-world.js';
import {sideBySideSteps} from './side-by-side-steps.js';

const PAGE = 'wiki/dependencies/Zod.md';
const RAISED_AT = 'c'.repeat(40);
const PAGE_HEAD = 'd'.repeat(40);

// Lines 3 and 4 are the pull request's own; the others stood before it.
const PAGE_LINES = [
  'An older claim.',
  'An older line.',
  'A new claim',
  'on two lines.',
];
const PAGE_DIFF = '@@ -3,0 +3,2 @@\n+A new claim\n+on two lines.\n';

const plan = (overrides: Partial<NarrowPlan> = {}): NarrowPlan => ({
  ancestor: 'b'.repeat(40),
  isSpecialistSeed: false,
  isWholeBranch: true,
  paths: [PAGE],
  priorFindings: [],
  reason: 'the whole branch is wiki wording',
  tier: 'prose',
  ...overrides,
});

type Report = {
  criterion?: string;
  line?: number;
  outcome?: Finding['outcome'];
  text?: string;
};

const wording = ({
  criterion = 'truthful',
  line = 3,
  outcome = 'recorded',
  text = 'A new claim',
}: Report): Finding => ({
  ...finding({
    file: PAGE,
    id: `${PROSE_SOURCE}#1`,
    line,
    severity: 'Minor',
    summary: proseSummary({criterion, fix: 'say what is true', text}),
  }),
  outcome,
  raisedAt: RAISED_AT,
  source: PROSE_SOURCE,
});

const uncommitted = {after: 'h', before: 'h', heldOut: [], isCommitted: false};

const harness = (
  found: readonly Finding[],
  {
    diff = PAGE_DIFF,
    stateDiff = '',
    whileCi = false,
  }: {diff?: string; stateDiff?: string; whileCi?: boolean} = {}
): {context: FlowContext; log: string[]; steps: FlowSteps} => {
  const log: string[] = [];
  const context = flowContext(
    fakeEffects({
      onRun: ({args}) => {
        if (args.includes('show')) return ok(PAGE_LINES.join('\n'));
        if (!args.includes('--unified=0')) return undefined;

        // As git does, leave the state file out only when the call excludes it.
        return ok(
          args.includes(':(top,exclude)wiki/.state.json') ? diff : (
            `${diff}${stateDiff}`
          )
        );
      },
    }),
    async () => {
      throw new Error('no model call');
    }
  );
  const steps: FlowSteps = {
    ...sideBySideSteps(() => steps),
    challengeFindings: async () => {},
    checkDirection: async () => {},
    judgeFinding: async () => {
      throw new Error('nothing to judge');
    },
    recordPreexisting: proveNothing,
    repairFinalGate: async () => uncommitted,
    routeAudit: () => ({reason: 'test', route: 'specialist'}),
    runFix: async () => uncommitted,
    runOracles: async () => '',
    runProseCheck: async () => {
      if (!whileCi) context.state.findings.push(...found);

      return undefined;
    },
    runPrReview: async () => [],
    runReview: async () => [],
    runWorthiness: async () => {},
    waitForCi: async () => {
      log.push('ci');

      if (whileCi) context.state.findings.push(...found);

      return {kind: 'green'};
    },
  };

  return {context, log, steps};
};

const stopOf = async (run: Promise<void>): Promise<unknown> =>
  run.then(
    () => undefined,
    (error: unknown) => error
  );

// The rule: a wording finding stops the run when it was left unfixed, says a
// sentence is false, and that sentence is on a line the pull request wrote or
// cannot be placed. A contradiction on an older line stops it too, unless the
// pull request added nothing but blank lines, an `updated:` date and wiki state.
describe('the wording check of a whole branch', () => {
  test.each<[string, Report]>([
    ['an unfixed untrue sentence of its own', {}],
    ['an unfixed inaccurate one', {criterion: 'accurate'}],
    ['one still open', {outcome: 'open'}],
    ['one the fixer called polish', {outcome: 'polish'}],
    ['one a requirement was read to dispute', {outcome: 'disputed'}],
    ['a criterion it does not know', {criterion: 'wrong'}],
    ['a sentence with no line', {line: 0}],
    ['a quote that is not on its line', {text: 'Another claim'}],
    [
      'a quote that starts on the line after the one it names',
      {line: 1, text: 'An older line.'},
    ],
    [
      'a quote running onto a line of its own',
      {line: 2, text: 'An older line. A new claim'},
    ],
    [
      'a contradiction in an older line',
      {criterion: 'consistent', line: 1, text: 'An older claim.'},
    ],
    [
      'a contradiction in an older line, its criterion numbered',
      {criterion: '6) consistent', line: 1, text: 'An older claim.'},
    ],
    [
      'a contradiction in an older line, its criterion reworded',
      {criterion: 'consistency', line: 1, text: 'An older claim.'},
    ],
  ])('parks on %s', async (_name, report) => {
    const found = wording(report);
    const {context, log, steps} = harness([found]);

    context.state.tier = plan();

    const stop = await stopOf(runProseTier(context, steps));

    expect(stop).toBeInstanceOf(AuditStop);
    expect(stop).toMatchObject({stopping: [found], verdict: 'parked'});
    expect(context.state.reviewedHead).toBeUndefined();
    expect(context.state.isEveryStageRun).toBe(true);
    expect(log).toEqual([]);
  });

  test.each<[string, Report]>([
    ['an untrue sentence in an older line', {line: 1, text: 'An older claim.'}],
    ['a fixed one', {outcome: 'fixed'}],
    ['a refuted one', {outcome: 'refuted'}],
    ['a long sentence', {criterion: 'brief'}],
    ['a needless sentence', {criterion: 'no-op'}],
    ['a loose term', {criterion: 'leading-words'}],
    ['a long sentence, its criterion numbered', {criterion: '3) brief'}],
  ])('ends clean on %s', async (_name, report) => {
    const {context, steps} = harness([wording(report)]);

    context.state.tier = plan();

    expect(await stopOf(runProseTier(context, steps))).toBeUndefined();
    expect(context.state.reviewedHead).toBe(context.preAuditHead);
  });

  test.each<[string, string, string?]>([
    ['only deletes text', '@@ -5,2 +4,0 @@\n-A dropped paragraph.\n-\n'],
    [
      'adds only a new updated date',
      '+++ b/page.md\n@@ -2 +2 @@\n-updated: 2026-01-01\n+updated: 2026-02-02\n@@ -9 +8,0 @@\n-Dropped.\n',
    ],
    [
      'adds only a single-quoted updated date',
      "@@ -2 +2 @@\n-updated: '2026-01-01'\n+updated: '2026-02-02'\n",
    ],
    [
      'adds only a double-quoted updated date',
      '@@ -2 +2 @@\n-updated: "2026-01-01"\n+updated: "2026-02-02"\n',
    ],
    ['adds only blank lines', '@@ -4,0 +5,2 @@\n+\n+  \n'],
    [
      'only deletes text and moves the wiki state',
      '@@ -5 +4,0 @@\n-A dropped paragraph.\n',
      '+++ b/wiki/.state.json\n@@ -2 +2 @@\n-  "last_evaluated_sha": "a"\n+  "last_evaluated_sha": "b"\n',
    ],
  ])(
    'ends clean on a contradiction in an older line when the branch %s',
    async (_name, diff, stateDiff) => {
      const found = wording({
        criterion: 'consistent',
        line: 1,
        text: 'An older claim.',
      });
      const {context, steps} = harness([found], {diff, stateDiff});

      context.state.tier = plan();

      expect(await stopOf(runProseTier(context, steps))).toBeUndefined();
    }
  );

  test('a false sentence left by a fix during the CI wait parks too', async () => {
    const {context, steps} = harness([wording({})], {whileCi: true});

    context.state.tier = plan();

    expect(await stopOf(runProseTier(context, steps))).toBeInstanceOf(
      AuditStop
    );
  });

  // The rerun after an accepted park only carries false wording, so the
  // park must name it.
  test.each<[string, Report, number]>([
    ['names a false sentence', {}, 2],
    ['does not name a long one', {criterion: 'brief'}, 1],
  ])(
    'a park on another finding %s left standing',
    async (_name, report, count) => {
      const found = wording(report);
      const {context, steps} = harness([found]);
      const defect = finding({
        file: PAGE,
        id: 'fix-review#1',
        severity: 'Major',
      });

      context.state.tier = plan();

      steps.runProseCheck = async () => {
        context.state.findings.push(found, defect);

        throw explainedPark('the judge upheld it', [defect]);
      };

      expect(await stopOf(runProseTier(context, steps))).toMatchObject({
        isReasonShown: true,
        message: 'the judge upheld it',
        stopping: [defect, found].slice(0, count),
        verdict: 'parked',
      });
    }
  );

  test('a requirement-conflict park keeps only its conflicts', async () => {
    const found = wording({});
    const {context, steps} = harness([found]);
    const conflict = finding({file: PAGE, id: 'fix-review#1'});

    context.state.tier = plan();

    steps.runProseCheck = async () => {
      context.state.findings.push(found, conflict);
      context.state.isConflictPark = true;

      throw new AuditStop('parked', 'a conflict', [conflict]);
    };

    expect(await stopOf(runProseTier(context, steps))).toMatchObject({
      stopping: [conflict],
    });
  });

  test('one a person accepted does not stop the run again', async () => {
    const found = wording({});
    const {context, steps} = harness([found]);

    context.state.tier = plan();
    context.state.everyAccept = [
      {finding: {...found, number: 1}, reason: 'true enough'},
    ];

    expect(await stopOf(runProseTier(context, steps))).toBeUndefined();
  });

  // Each check words the criterion and the fix anew, so an accept settles the
  // quoted sentence. One given on style says nothing about whether it is true.
  test.each<[string, string, boolean]>([
    ['a false sentence', 'accurate', false],
    ['a long sentence', 'brief', true],
  ])(
    'an accept of %s, raised again in other words',
    async (_name, accepted, isParked) => {
      const found = wording({});
      const {context, steps} = harness([found]);
      const summary = proseSummary({
        criterion: accepted,
        fix: 'another wording of the fix',
        text: 'A new claim',
      });

      context.state.tier = plan();
      context.state.everyAccept = [
        {finding: {...found, number: 1, summary}, reason: 'true enough'},
      ];

      expect((await stopOf(runProseTier(context, steps))) !== undefined).toBe(
        isParked
      );
    }
  );

  // The other side of a contradiction is not named, so the same quoted text can
  // be a new defect.
  test.each<[string, string, string, boolean]>([
    ['of its truth on this head', 'truthful', RAISED_AT, true],
    ['of a contradiction on this head', 'consistent', RAISED_AT, false],
    ['of a contradiction on an earlier head', 'consistent', PAGE_HEAD, true],
  ])(
    'a contradiction raised after an accept %s',
    async (_name, criterion, head, isParked) => {
      const found = wording({criterion: 'consistent'});
      const {context, steps} = harness([found]);
      const summary = proseSummary({
        criterion,
        fix: 'another wording of the fix',
        text: 'A new claim',
      });

      context.state.tier = plan();
      context.state.everyAccept = [
        {finding: {...found, number: 1, summary}, head, reason: 'true enough'},
      ];

      expect((await stopOf(runProseTier(context, steps))) !== undefined).toBe(
        isParked
      );
    }
  );

  test('a rerun from an earlier record keeps recording it', async () => {
    const {context, steps} = harness([wording({})]);

    context.state.tier = plan({isWholeBranch: undefined});

    expect(await stopOf(runProseTier(context, steps))).toBeUndefined();
  });
});
