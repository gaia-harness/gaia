// gaia-line-limit: exempt until this file is split
/** A Minor the audit's own fix broke follows one rule in both audits: repaired while a repair is left, and listed otherwise. */
import {describe, expect, test} from 'vitest';
import {renderComment} from '../comment.js';
import {
  minorBreaksToCheck,
  settleHeldBreaks,
  settleMinorBreaks,
  unnamedRepairs,
} from '../fix-breaks.js';
import {REASON_TAGS} from '../reason-tags.js';
import {reviewFix} from '../run-repair.js';
import {runReview} from '../run-review.js';
import type {Finding} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import {summary as auditSummary} from './comment-fixtures.js';
import {
  auditWorld,
  editSource,
  PROTECTED_CODE,
  rebuild,
} from './fix-review-world.js';
import {scriptedCalls} from './fix-world.js';
import {write} from './gate-manifest-repo.js';
import {broken, byText, fixesOf, ownFixRun, SOURCE} from './own-fix-world.js';
import {byId, harness, MAJOR, MINOR, raise, stopOf} from './run-harness.js';

const LISTED_BREAK = {admittedAs: 'fix-break', outcome: 'recorded'};

describe('the specialist audit', () => {
  const BREAK = {...MINOR, workedBefore: true} satisfies Partial<Finding>;

  test('repairs one while a repair is left', async () => {
    const run = harness({
      reviews: {'fix-review-1': [BREAK], review: [MAJOR]},
    });

    expect(await stopOf(run)).toBeUndefined();
    expect(run.log).toContain('fix fix-review-1');
    expect(byId(run.context, 'fix-review-1#1')?.outcome).toBe('fixed');
  });

  test.each<[string, Partial<Finding>]>([
    ['is rare and harmless', {...BREAK, isRareAndHarmless: true}],
    [
      'no user would notice',
      {
        ...BREAK,
        outcome: 'recorded',
        recordedTag: REASON_TAGS.unnoticed,
      },
    ],
    ['was there before the fix', {...MINOR, workedBefore: false}],
  ])('spends no repair on a Minor that %s', async (_name, minor) => {
    const run = harness({
      reviews: {'fix-review-1': [minor], review: [MAJOR]},
    });

    expect(await stopOf(run)).toBeUndefined();
    expect(run.log).not.toContain('fix fix-review-1');
    expect(byId(run.context, 'fix-review-1#1')?.outcome).toBe('recorded');
  });

  test('records a rare and harmless one without the requirement nothing checked', async () => {
    const run = harness({
      reviews: {
        'fix-review-1': [
          {
            ...BREAK,
            isRareAndHarmless: true,
            requirement: {id: 'R1', text: 'a stated text'},
          },
        ],
        review: [MAJOR],
      },
    });

    run.context.call = async () => callResult({result: 'BRIEF-SILENT'});

    expect(await stopOf(run)).toBeUndefined();

    const recorded = byId(run.context, 'fix-review-1#1');

    expect(recorded?.recordedTag).toBe(REASON_TAGS.rareAndHarmless);
    expect(recorded?.requirement).toBeUndefined();
  });

  test('keeps the requirement the review names once the brief confirms it', async () => {
    const text = 'the list keeps every row';
    const run = harness({
      reviews: {
        'fix-review-1': [{...BREAK, requirement: {id: 'R1', text}}],
        review: [MAJOR],
      },
    });

    run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
    run.context.call = async () =>
      callResult({result: `BRIEF-REQUIRES: "${text}"`});

    expect(await stopOf(run)).toBeUndefined();
    expect(byId(run.context, 'fix-review-1#1')?.requirement).toEqual({
      id: 'R1',
      text,
    });
  });

  test('has the claim of a new Minor the fix did not break checked', async () => {
    const text = 'the list keeps every row';
    const run = harness({
      reviews: {
        'fix-review-1': [
          {...MINOR, requirement: {id: 'R1', text}, workedBefore: false},
        ],
        review: [MAJOR],
      },
    });

    run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
    run.context.isUnacceptedAuthored = () => true;
    run.context.call = async () => callResult({result: 'BRIEF-SILENT'});

    await stopOf(run);

    expect(byId(run.context, 'fix-review-1#1')?.requirement).toBeUndefined();
  });

  test('has the claim of an earlier finding it broke checked, and marks it unchecked until then', () => {
    const {context} = harness({});
    const [earlier] = raise(context, 'review', [
      {...BREAK, requirement: {id: 'R1', text: 'a stated text'}},
    ]);
    const answer = {
      earlier: new Set(context.state.findings),
      found: [],
      isEachAnswered: true,
      repairs: unnamedRepairs(context, 'HEAD'),
    };

    expect(minorBreaksToCheck(context, answer)).toEqual([earlier]);

    settleMinorBreaks(context, answer);

    expect(earlier).toMatchObject({
      admittedAs: 'fix-break',
      isRequirementUnchecked: true,
    });
  });

  test('neither repairs nor parks on one held as security', async () => {
    const run = harness({
      repairsFinalGate: true,
      reviews: {'final-gate-fix-review': [{...BREAK, isSecurity: true}]},
    });

    expect(await stopOf(run)).toBeUndefined();

    const held = byId(run.context, 'final-gate-fix-review#1');

    expect(held?.outcome).toBe('recorded');
    expect(held?.admittedAs).toBeUndefined();
  });

  test('spends no repair on one held as security while a repair is left', async () => {
    const run = harness({
      reviews: {
        'fix-review-1': [{...BREAK, isSecurity: true}],
        review: [MAJOR],
      },
    });

    expect(await stopOf(run)).toBeUndefined();
    expect(run.log).not.toContain('fix fix-review-1');
    expect(byId(run.context, 'fix-review-1#1')?.outcome).toBe('recorded');
  });

  test('lists a break once the judge refutes the security finding that held it', async () => {
    const run = harness({
      repairsFinalGate: true,
      reviews: {
        'final-gate-fix-review': [
          {...MAJOR, isSecurity: true},
          {...BREAK, isFlaggedSecurity: false, isSecurity: true},
        ],
      },
    });

    expect(await stopOf(run)).toBeUndefined();
    expect(run.log).toContain('judge final-gate-fix-review#1');
    expect(byId(run.context, 'final-gate-fix-review#2')).toMatchObject(
      LISTED_BREAK
    );
  });

  test('keeps the requirement of a held break the brief confirms once the hold ends', async () => {
    const text = 'the list keeps every row';
    const run = harness({
      repairsFinalGate: true,
      reviews: {
        'final-gate-fix-review': [
          {...MAJOR, isSecurity: true},
          {
            ...BREAK,
            isFlaggedSecurity: false,
            isSecurity: true,
            requirement: {id: 'R1', text},
          },
        ],
      },
    });

    run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
    run.context.call = async () =>
      callResult({result: `BRIEF-REQUIRES: "${text}"`});

    expect(await stopOf(run)).toBeUndefined();
    expect(byId(run.context, 'final-gate-fix-review#2')).toMatchObject({
      ...LISTED_BREAK,
      requirement: {id: 'R1', text},
    });
  });

  test('lists one no user would notice once the security finding that held it is refuted', async () => {
    const run = harness({
      repairsFinalGate: true,
      reviews: {
        'final-gate-fix-review': [
          {...MAJOR, isSecurity: true},
          {
            ...BREAK,
            isFlaggedSecurity: false,
            isSecurity: true,
            unnoticedNote: 'only the server log shows it',
          },
        ],
      },
    });

    expect(await stopOf(run)).toBeUndefined();
    expect(byId(run.context, 'final-gate-fix-review#2')).toMatchObject({
      outcome: 'recorded',
      recordedTag: REASON_TAGS.unnoticed,
    });
  });

  // A break held under a flagged Major's file, then that Major refuted.
  const heldThenRefuted = (
    overrides: Partial<Finding>,
    accepted: readonly string[] = []
  ) => {
    const {context} = harness({});
    const [cover, held] = raise(context, 'fix-review-1', [
      {...MAJOR, isFlaggedSecurity: true, isSecurity: true},
      {...BREAK, isFlaggedSecurity: false, isSecurity: true, ...overrides},
    ]);

    if (cover === undefined || held === undefined) {
      throw new Error('both findings are raised');
    }

    context.state.accepted = accepted.map((summary, index) => ({
      finding: {
        file: 'src/other.ts',
        id: `accepted#${index + 1}`,
        isSecurity: true,
        number: index + 1,
        severity: 'Major',
        summary,
      },
      reason: 'kept as it is',
    }));
    context.state.findings = [cover, held];

    const answer = {
      earlier: new Set<Finding>(),
      found: [held],
      isEachAnswered: true,
      repairs: unnamedRepairs(context, 'c1'),
    };

    const settle = () => {
      settleMinorBreaks(context, answer);
    };

    settle();
    cover.outcome = 'refuted';

    return {context, held, settle};
  };

  test('records a rare and harmless break whose cover a challenger refutes', () => {
    const {held, settle} = heldThenRefuted({isRareAndHarmless: true});

    settle();

    expect(held.recordedTag).toBe(REASON_TAGS.rareAndHarmless);
    expect(held.admittedAs).toBeUndefined();
  });

  test('keeps the security mark of a held break that states an accepted security problem', () => {
    const problem = 'the token is logged';
    const {context, held} = heldThenRefuted({summary: problem}, [problem]);

    settleHeldBreaks(context);

    expect(held.isSecurity).toBe(true);
    expect(held.admittedAs).toBe('fix-break');
    expect(held.summary).toBe(problem);

    const published = renderComment(
      auditSummary({
        accepted: context.state.accepted,
        findings: context.state.findings,
        verdict: 'parked',
      })
    );

    expect(published).not.toContain(problem);
  });

  test('keeps the requirement of a held break the challenge step admitted', () => {
    const {context, held, settle} = heldThenRefuted({});

    held.requirement = {id: 'R1', text: 'a stated text'};
    held.admittedAs = 'requirement';
    settle();
    settleHeldBreaks(context);

    expect(held.requirement).toEqual({id: 'R1', text: 'a stated text'});
    expect(held.admittedAs).toBe('fix-break');
  });

  test.each<[string, Partial<Finding>, boolean]>([
    ['an earlier finding reported again', {}, true],
    [
      'a new one the challenge step admitted',
      {admittedAs: 'requirement'},
      false,
    ],
  ])(
    'records a rare and harmless break under that reason for %s',
    (_name, overrides, isEarlier) => {
      const {context} = harness({});
      const [held] = raise(context, 'review', [
        {
          ...BREAK,
          ...overrides,
          isRareAndHarmless: true,
          requirement: {id: 'R1', text: 'a stated text'},
        },
      ]);
      const found = held === undefined ? [] : [held];

      settleMinorBreaks(context, {
        earlier: new Set(isEarlier ? found : []),
        found,
        isEachAnswered: true,
        repairs: unnamedRepairs(context, 'c1'),
      });

      expect(held?.recordedTag).toBe(REASON_TAGS.rareAndHarmless);
      expect(held?.requirement).toBeUndefined();
      expect(held?.admittedAs).toBeUndefined();
    }
  );

  test('keeps the admitted requirement of an earlier rare and harmless break that has no mark', () => {
    const {context} = harness({});
    const requirement = {id: 'R1', text: 'a stated text'};
    const found = raise(context, 'review', [
      {
        ...BREAK,
        admittedAs: 'requirement',
        isRareAndHarmless: true,
        requirement,
      },
    ]);

    settleMinorBreaks(context, {
      earlier: new Set(found),
      found,
      isEachAnswered: true,
      repairs: unnamedRepairs(context, 'c1'),
    });

    expect(found[0]).toMatchObject({admittedAs: 'fix-break', requirement});
  });

  test('repairs a Minor no user would notice when it may be a security repair that did not hold', async () => {
    const run = harness({
      reviews: {
        'fix-review-1': [
          {
            ...MINOR,
            outcome: 'recorded',
            recordedTag: REASON_TAGS.unnoticed,
            workedBefore: false,
          },
        ],
        review: [{...MAJOR, isSecurity: true}],
      },
    });

    run.context.isUnacceptedAuthored = () => true;
    await stopOf(run);

    expect(run.log).toContain('fix fix-review-1');
  });

  test('waits for CI and lists one when no repair is left', async () => {
    const run = harness({
      repairsFinalGate: true,
      reviews: {'final-gate-fix-review': [BREAK]},
    });

    expect(await stopOf(run)).toBeUndefined();
    expect(run.log).toContain('ci');
    expect(byId(run.context, 'final-gate-fix-review#1')).toMatchObject(
      LISTED_BREAK
    );
  });

  test('lists one a CI fix made, and waits for CI on that fix', async () => {
    const run = harness({
      ci: [
        {
          findings: [{file: 'Lint', severity: 'Critical', summary: 'Lint red'}],
          kind: 'new-failures',
        },
      ],
      reviews: {'ci-fix-review': [BREAK]},
    });

    expect(await stopOf(run)).toBeUndefined();
    expect(run.log.filter((line) => line === 'ci')).toHaveLength(2);
    expect(byId(run.context, 'ci-fix-review#1')).toMatchObject(LISTED_BREAK);
  });

  test.each([
    ["that fix's commits alone", SOURCE, false],
    [
      'the whole branch, naming the commits to answer for',
      PROTECTED_CODE,
      true,
    ],
  ])(
    'asks its fix review what the fix broke when it reads %s',
    async (_name, file, isWholeBranch) => {
      const world = auditWorld();
      const fix = world.fix(() => {
        write(world.root, file, 'changed\n');
      });
      const {call, specs} = scriptedCalls([() => ({result: '[]'})]);
      const {context, steps} = harness({});

      Object.assign(context, {...world.context, call});
      await reviewFix(
        {context, heldOut: [], steps: {...steps, runReview}},
        'fix-review-1',
        {...fix, heldOut: [], isCommitted: true}
      );

      const prompt = specs[0]?.prompt ?? '';

      expect(prompt).toContain('Did it break anything that worked before it?');
      expect(
        prompt.includes(`they mean \`${fix.before}...${fix.after}\``)
      ).toBe(isWholeBranch);
    }
  );

  test('names the commits to answer for to a fix review that reads edited files in full beside a rebuilt bundle', async () => {
    const world = auditWorld();
    const fix = world.fix(() => {
      editSource(world);
      rebuild(world);
    });
    const {call, specs} = scriptedCalls([() => ({result: '[]'})]);
    const {context, steps} = harness({});

    Object.assign(context, {...world.context, call});
    await reviewFix(
      {context, heldOut: [], steps: {...steps, runReview}},
      'fix-review-1',
      {...fix, heldOut: [], isCommitted: true}
    );

    expect(specs[0]?.prompt).toContain(
      `they mean \`${fix.before}...${fix.after}\``
    );
  });
});

describe('the default audit', () => {
  const NOTICED = {summary: 'the button does nothing'};
  const UNNOTICED = {
    nearest_requirement: 'none',
    summary: 'a log line lost its prefix',
    unnoticed_because: 'only the server log shows it',
  };

  test('repairs the one a user would notice and lists the other', async () => {
    const run = ownFixRun({
      reviews: [[broken(NOTICED), broken(UNNOTICED)], []],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(2);
    expect(byText(run, NOTICED.summary)?.outcome).toBe('fixed');
    expect(byText(run, UNNOTICED.summary)).toMatchObject({
      outcome: 'recorded',
      recordedTag: 'No user would notice',
    });
  });

  test('lists the one a user would notice when no repair is left', async () => {
    const run = ownFixRun({
      reviews: [
        [broken(NOTICED)],
        [broken({...NOTICED, summary: 'the button is gone'})],
        [broken({...NOTICED, summary: 'the form is gone'})],
      ],
    });

    await run.run();

    expect(byText(run, 'the button is gone')).toMatchObject(LISTED_BREAK);
  });
});
