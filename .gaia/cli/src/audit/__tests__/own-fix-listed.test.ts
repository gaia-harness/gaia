/**
 * The Minors a default audit would only list, when the review of its own fix
 * says more of them: a stated requirement they break, or a higher severity.
 */
import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {REASON_TAGS} from '../reason-tags.js';
import {callResult} from './challenge-fixtures.js';
import type {OwnFixRun} from './own-fix-world.js';
import {
  broken,
  byText,
  fixesOf,
  ownFixRun,
  parkedOn,
  reported,
} from './own-fix-world.js';

const TEXT = 'One submission never creates two events.';
const SUMMARY = 'a second press still creates two events';

const older = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> =>
  reported({
    requirement: {id: 'Q1', text: TEXT},
    summary: SUMMARY,
    worked_before: false,
    ...overrides,
  });

/** Gives the run its one requirement, and `reply` to each check of the brief; returns what those checks were asked. */
const briefAnswers = (run: OwnFixRun, reply: string | undefined): string[] => {
  const asked: string[] = [];
  const review = run.context.call;

  run.context.state.requirements = [{id: 'Q1', source: 'issue #1', text: TEXT}];

  run.context.call = async (spec) => {
    if (spec.kind !== 'dispute') return review(spec);

    asked.push(spec.label);

    if (reply === undefined) throw new AuditStop('interrupted', 'rate limit');

    return callResult({result: reply});
  };

  return asked;
};

const REQUIRES = `BRIEF-REQUIRES: "${TEXT}"`;
const FIRST_FIX = 'fix review first-review#1';

describe('a finding of the fix review that names a stated requirement', () => {
  test.each([
    ['older than the fix', {}],
    ['that the fix wrote', {from_fix: true}],
    ['rare and harmless', {rare_and_harmless: true}],
  ])('is repaired once the brief confirms it: %s', async (_name, overrides) => {
    const run = ownFixRun({reviews: [[older(overrides)], []]});
    const asked = briefAnswers(run, REQUIRES);

    await run.run();

    expect(asked).toHaveLength(1);
    expect(fixesOf(run)).toEqual([
      FIRST_FIX,
      'fix fix-review own-fix-review-1#1',
    ]);
    expect(byText(run, SUMMARY)?.outcome).toBe('fixed');
    expect(run.context.state.leftovers).toEqual([]);
  });

  test.each([
    ['a new Major the fix did not break', {severity: 'Major'}],
    [
      'a rare and harmless Minor the fix broke',
      {rare_and_harmless: true, worked_before: true},
    ],
    [
      'a break that also names its rare case and worst outcome',
      {
        rare_and_harmless: true,
        rare_case: 'the second press lands mid-save',
        worked_before: true,
        worst_outcome: 'one extra event',
      },
    ],
  ])('is repaired as well for %s', async (_name, overrides) => {
    const run = ownFixRun({reviews: [[older(overrides)], []]});
    const asked = briefAnswers(run, REQUIRES);

    await run.run();

    expect(asked).toHaveLength(1);
    expect(fixesOf(run)).toEqual([
      FIRST_FIX,
      'fix fix-review own-fix-review-1#1',
    ]);
    expect(byText(run, SUMMARY)?.outcome).toBe('fixed');
  });

  test('loses the claim an earlier finding gained when the brief does not require it', async () => {
    const run = ownFixRun({
      reviews: [[broken()], [older({id: 'first-review#1'})]],
    });
    const asked = briefAnswers(run, 'BRIEF-SILENT');

    await run.run();

    expect(asked).toHaveLength(1);
    expect(run.context.state.findings[0]?.requirement).toBeUndefined();
  });

  test('loses the claim a still open earlier finding gained when the brief does not require it', async () => {
    const run = ownFixRun({
      leaves: {review: {outcome: 'open'}},
      reviews: [[older({id: 'first-review#1'})]],
    });
    const asked = briefAnswers(run, 'BRIEF-SILENT');

    // An open finding may park the run; the claim is what this reads.
    await run.run().catch((error: unknown) => {
      if (!(error instanceof AuditStop)) throw error;
    });

    expect(asked).toHaveLength(1);
    expect(run.context.state.findings[0]?.requirement).toBeUndefined();
  });

  test('is only listed, with no claim, when the brief does not require it', async () => {
    const run = ownFixRun({reviews: [[older()]]});

    briefAnswers(run, 'BRIEF-SILENT');
    await run.run();

    expect(fixesOf(run)).toEqual([FIRST_FIX]);
    expect(run.context.state.leftovers).toMatchObject([
      {summary: SUMMARY, tag: REASON_TAGS.olderThanFix},
    ]);
    expect(run.context.state.leftovers[0]?.requirement).toBeUndefined();
  });

  test('is only listed, as rare and harmless, when it is such a Note and the brief does not require it', async () => {
    const run = ownFixRun({
      reviews: [
        [
          older({
            rare_case: 'the second press lands mid-save',
            severity: 'Note',
            worked_before: true,
            worst_outcome: 'one extra event',
          }),
        ],
      ],
    });
    const asked = briefAnswers(run, 'BRIEF-SILENT');

    await run.run();

    expect(asked).toHaveLength(1);
    expect(fixesOf(run)).toEqual([FIRST_FIX]);
    expect(run.context.state.leftovers).toMatchObject([
      {summary: SUMMARY, tag: REASON_TAGS.rareAndHarmless},
    ]);
  });

  test('is listed with the requirement when no repair is left', async () => {
    const run = ownFixRun({reviews: [[broken()], [older()]]});

    briefAnswers(run, REQUIRES);
    await run.run();

    expect(fixesOf(run)).toHaveLength(2);
    expect(run.context.state.leftovers).toMatchObject([
      {requirement: TEXT, summary: SUMMARY, tag: REASON_TAGS.requirementLate},
    ]);
  });

  test('stays open for the next run when the check never answered', async () => {
    const run = ownFixRun({reviews: [[older()]]});

    briefAnswers(run, undefined);

    await expect(run.run()).rejects.toMatchObject({verdict: 'interrupted'});
    expect(byText(run, SUMMARY)).toMatchObject({
      isRequirementUnchecked: true,
      outcome: 'open',
    });
  });

  test('costs no call when it names none', async () => {
    const run = ownFixRun({reviews: [[older({requirement: null})]]});
    const asked = briefAnswers(run, REQUIRES);

    await run.run();

    expect(asked).toEqual([]);
    expect(run.specs).toHaveLength(1);
    expect(fixesOf(run)).toEqual([FIRST_FIX]);
  });
});

test.each([
  [
    'parks the run as a Major left open',
    'Major',
    {outcome: 'open'},
    /confirmed Major was left open/,
  ],
  [
    'parks the run as a protected Critical',
    'Critical',
    {outcome: 'protected'},
    /confirmed Critical whose only fix edits a protected path/,
  ],
] as const)(
  'a Minor held on a protected path that the review raises %s',
  async (_name, severity, raised, reason) => {
    const note = 'protected path: .claude/hooks/a.sh: the hook has to change';
    const run = ownFixRun({
      leaves: {review: {notes: [note], outcome: 'protected'}},
      reviews: [
        [broken()],
        [reported({id: 'first-review#1', severity, worked_before: false})],
      ],
    });

    await expect(run.run()).rejects.toMatchObject(parkedOn(reason));
    expect(run.context.state.findings[0]).toMatchObject({
      ...raised,
      notes: expect.arrayContaining([note]) as string[],
      severity,
    });
  }
);

test('a Minor held on a protected path that stays a Minor is only recorded', async () => {
  const run = ownFixRun({
    leaves: {review: {outcome: 'protected'}},
    reviews: [
      [broken()],
      [reported({id: 'first-review#1', worked_before: false})],
    ],
  });

  await run.run();

  expect(run.context.state.leftovers).toMatchObject([
    {class: 'audit-protected', severity: 'Minor'},
  ]);
});
