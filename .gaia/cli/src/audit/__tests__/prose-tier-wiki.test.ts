import {describe, expect, test} from 'vitest';
import {AuditStop, explainedPark} from '../audit-stop.js';
import {proseSummary} from '../prose-summary.js';
import {runProseTier} from '../prose-tier.js';
import type {Finding} from '../state.js';
import {PROSE_SOURCE} from '../state.js';
import type {NarrowPlan} from '../tier.js';
import {finding} from './comment-fixtures.js';
import {harness} from './prose-tier-wiki-harness.js';

const PAGE = 'wiki/dependencies/Zod.md';
const RAISED_AT = 'c'.repeat(40);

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

  // Each check words the fix anew, so an accept covers the same quote under the
  // same criterion. The other side of a contradiction is not named, so the same
  // quote can be a new defect.
  test.each<[string, Report, Report, boolean]>([
    ['the same sentence', {}, {}, false],
    ['the same sentence, disputed', {}, {outcome: 'disputed'}, false],
    ['the same sentence quoted longer', {}, {text: 'A new claim on'}, true],
    [
      'the same sentence quoted longer, disputed',
      {},
      {outcome: 'disputed', text: 'A new claim on two lines.'},
      true,
    ],
    ['another truth criterion', {criterion: 'accurate'}, {}, true],
    ['a style criterion', {criterion: 'brief'}, {}, true],
    [
      'a contradiction, by a truth finding',
      {criterion: 'consistent'},
      {},
      true,
    ],
    [
      'the same contradiction',
      {criterion: 'consistent'},
      {criterion: 'consistent'},
      true,
    ],
    ['a finding that quotes nothing', {text: ''}, {text: ''}, true],
  ])(
    'an accept of %s, its fix worded anew',
    async (_name, accepted, raised, isParked) => {
      const {context, steps} = harness([wording(raised)]);
      const summary = proseSummary({
        criterion: accepted.criterion ?? 'truthful',
        fix: 'another wording of the fix',
        text: accepted.text ?? 'A new claim',
      });

      context.state.tier = plan();
      context.state.everyAccept = [
        {
          finding: {...wording(accepted), number: 1, summary},
          reason: 'true enough',
        },
      ];

      expect((await stopOf(runProseTier(context, steps))) !== undefined).toBe(
        isParked
      );
    }
  );

  test('an accept of a contradiction settles it under the same summary', async () => {
    const found = wording({criterion: 'consistent'});
    const {context, steps} = harness([found]);

    context.state.tier = plan();
    context.state.everyAccept = [
      {finding: {...found, number: 1}, reason: 'both hold'},
    ];

    expect(await stopOf(runProseTier(context, steps))).toBeUndefined();
  });

  test('a rerun from an earlier record keeps recording it', async () => {
    const {context, steps} = harness([wording({})]);

    context.state.tier = plan({isWholeBranch: undefined});

    expect(await stopOf(runProseTier(context, steps))).toBeUndefined();
  });
});
