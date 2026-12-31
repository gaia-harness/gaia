/** A break of the audit's own fix that an earlier run left, met by the next run on a real repository. */
import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {Acceptance} from '../accept.js';
import {carryFixBreaks} from '../carried-breaks.js';
import {findingRow} from '../comment-finding-row.js';
import {settleCarriedLeftovers} from '../leftover-settle.js';
import {replacedFindings} from '../parked-minors.js';
import {leftStandingTag, REASON_TAGS} from '../reason-tags.js';
import {ownFixRecordFields} from '../record.js';
import {admitRequirementBreaks} from '../requirement-admit.js';
import {addFindings} from '../review.js';
import type {Finding} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import {write} from './gate-manifest-repo.js';
import {closeRecords, keepRecords} from './own-fix-records-world.js';
import type {OwnFixRun, Route} from './own-fix-world.js';
import {
  BROKEN,
  fixesOf,
  ownFixRun,
  parkedOn,
  recordAt,
  RED,
  reported,
} from './own-fix-world.js';

const MAJOR_BROKEN = {...BROKEN, severity: 'Major' as const};

const newerHead = ({context, world}: OwnFixRun): void => {
  write(world.root, 'wiki/a.md', 'A page.\n');
  context.preAuditHead = world.commit();
};

describe.each<Route>(['default', 'light'])(
  'a rerun on the head a break was left at, %s route',
  (route) => {
    test('waits for CI and lists a Minor break its fix leaves', async () => {
      const run = ownFixRun({
        findings: [],
        leaves: {review: {outcome: 'open'}},
        reviews: [[]],
        route,
      });

      recordAt(run, run.context.preAuditHead);
      carryFixBreaks(run.context);
      await run.run();

      expect(fixesOf(run)).toEqual(['fix review own-fix-review-1#1']);
      expect(run.log).toContain('ci');
      expect(run.context.state.leftovers).toMatchObject([
        {severity: 'Minor', summary: BROKEN.summary},
      ]);
    });

    test('ends clean once its fix repairs the break', async () => {
      const run = ownFixRun({findings: [], reviews: [[]], route});

      recordAt(run, run.context.preAuditHead);
      carryFixBreaks(run.context);
      await run.run();

      expect(run.context.state.findings).toMatchObject([
        {id: 'own-fix-review-1#1', outcome: 'fixed'},
      ]);
    });
  }
);

describe('a rerun after newer commits', () => {
  test('has its review check the break again, and takes one it still finds as open', async () => {
    const run = ownFixRun({findings: []});

    recordAt(run, run.context.preAuditHead);
    newerHead(run);
    carryFixBreaks(run.context);
    await run.run();

    expect(run.context.state.findings).toEqual([]);
    expect(
      readFileSync(
        path.join(run.context.auditFolder, 'review-prior-findings.json'),
        'utf8'
      )
    ).toContain('the last row is gone');

    run.context.state.tier = {reason: 'no seed', tier: 'full'};

    expect(
      addFindings(run.context, 'first-review', [reported({id: BROKEN.id})])
    ).toMatchObject([
      {admittedAs: 'fix-break', id: BROKEN.id, outcome: 'open'},
    ]);
  });

  test.each([
    ['still carries it when that run never finished its review', false, 1],
    ['drops it when that run reviewed the code and left none', true, 0],
  ])('past a newer record, %s', (_name, isReviewed, count) => {
    const run = ownFixRun({});

    recordAt(run, run.context.preAuditHead);
    recordAt(run, 'b'.repeat(40), {
      findings: [],
      reviewed: isReviewed,
      written_at: '2026-12-12T00:00:00.000Z',
    });
    newerHead(run);
    carryFixBreaks(run.context);

    expect(run.context.state.carriedBreaks).toHaveLength(count);
  });
});

test('carries a break past a run on the same head that reviewed nothing', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [],
    replaced_findings: [BROKEN],
    reviewed: undefined,
    reviewed_head: undefined,
  });
  carryFixBreaks(run.context);

  expect(run.context.state.findings).toMatchObject([
    {id: BROKEN.id, outcome: 'open'},
  ]);
});

test('parks on a record that names a break and cannot be read', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [{...BROKEN, recorded_tag: 'a renamed tag' as never}],
  });

  expect(() => {
    carryFixBreaks(run.context);
  }).toThrow(/may be missing, since an earlier record could not be read/);
});

// As an older driver wrote it: only the route is one the schema refuses.
const LOOP_ROUTE = 'loop' as never;

test('takes the breaks of a record a `--loop` run left, without parking', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {route: LOOP_ROUTE});
  carryFixBreaks(run.context);

  expect(run.context.state.findings).toMatchObject([
    {id: BROKEN.id, outcome: 'open'},
  ]);
});

test('keeps a `--loop` record’s breaks once an unfinished run replaces it', () => {
  const run = ownFixRun({});
  const head = run.context.preAuditHead;

  recordAt(run, head, {route: LOOP_ROUTE});
  const replaced = replacedFindings(run.context);

  recordAt(run, head, {findings: [], reviewed: undefined, ...replaced});
  carryFixBreaks(run.context);

  expect(run.context.state.findings).toMatchObject([
    {id: BROKEN.id, outcome: 'open'},
  ]);
});

test.each([
  ['does not parse', keepRecords],
  ['cannot be opened', closeRecords],
])(
  'keeps parking once the park over a record that %s is published',
  (_name, breakRecords) => {
    const run = ownFixRun({});
    const head = run.context.preAuditHead;

    recordAt(run, head, {
      findings: [{...BROKEN, recorded_tag: 'a renamed tag' as never}],
    });
    const restore = breakRecords(run);
    const replaced = replacedFindings(run.context);

    restore();
    recordAt(run, head, {findings: [], reviewed: undefined, ...replaced});

    expect(() => {
      carryFixBreaks(run.context);
    }).toThrow(/may be missing.*has to move or delete/);
  }
);

test('parks on a record that cannot be opened', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead);
  closeRecords(run);

  expect(() => {
    carryFixBreaks(run.context);
  }).toThrow(/may be missing, since an earlier record could not be read/);
});

test('ignores an unreadable record older than a run that reviewed the code', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [{...BROKEN, recorded_tag: 'a renamed tag' as never}],
  });
  recordAt(run, 'b'.repeat(40), {
    findings: [],
    written_at: '2026-12-12T00:00:00.000Z',
  });

  expect(() => {
    carryFixBreaks(run.context);
  }).not.toThrow();
});

test('its one repair takes a carried break the first fix left, with what the review found', async () => {
  const run = ownFixRun({
    findings: [],
    leaves: {review: {outcome: 'recorded'}},
    reviews: [[reported({summary: 'another', worked_before: true})], []],
  });

  recordAt(run, run.context.preAuditHead, {
    findings: [{...BROKEN, id: 'earlier#1'}],
  });
  carryFixBreaks(run.context);
  await run.run();

  expect(fixesOf(run)).toEqual([
    'fix review earlier#1',
    'fix fix-review own-fix-review-1#1,earlier#1',
  ]);
  expect(run.specs).toHaveLength(2);
});

test('its one repair also takes a red CI when the first fix left the carried break', async () => {
  const run = ownFixRun({
    ci: [RED],
    findings: [],
    leaves: {review: {outcome: 'recorded'}},
    reviews: [[reported({summary: 'another', worked_before: true})], []],
  });

  recordAt(run, run.context.preAuditHead, {
    findings: [{...BROKEN, id: 'earlier#1'}],
  });
  carryFixBreaks(run.context);
  await run.run();

  expect(fixesOf(run)).toEqual([
    'fix review earlier#1',
    'fix fix-review own-fix-review-1#1,earlier#1,ci#1',
  ]);
});

test('parks on an unreadable record that holds only the mark of a lost break', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [],
    replaced_break_unread: true,
    verdict: 'a renamed verdict' as never,
  });

  expect(() => {
    carryFixBreaks(run.context);
  }).toThrow(/may be missing, since an earlier record could not be read/);
});

test('ignores and drops the lost-break mark of a run that reviewed the code', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [],
    replaced_break_unread: true,
  });

  expect(() => {
    carryFixBreaks(run.context);
  }).not.toThrow();
  expect(replacedFindings(run.context)).not.toHaveProperty(
    'replaced_break_unread'
  );
});

test('a rerun that leaves a carried Major break unrepaired parks without waiting for CI', async () => {
  const run = ownFixRun({
    findings: [],
    leaves: {review: {outcome: 'open'}},
    reviews: [[]],
  });

  recordAt(run, run.context.preAuditHead, {findings: [MAJOR_BROKEN]});
  carryFixBreaks(run.context);

  await expect(run.run()).rejects.toMatchObject(parkedOn(/still broken/));
  expect(run.log).not.toContain('ci');
});

test.each([
  ['whose confirmed requirement the brief no longer states', true],
  ['that broke no requirement', false],
])(
  'a carried break %s, reported again with another one, has that claim checked before it is shown',
  async (_name, hasOldClaim) => {
    const text = 'the list keeps every row';
    const run = ownFixRun({findings: []});

    run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
    recordAt(run, run.context.preAuditHead, {
      findings: [
        {
          ...BROKEN,
          ...(hasOldClaim && {
            requirement: {admitted: true, id: 'R1', text: 'an older wording'},
          }),
        },
      ],
    });
    newerHead(run);
    carryFixBreaks(run.context);
    run.context.state.tier = {reason: 'no seed', tier: 'full'};

    const [again] = addFindings(run.context, 'first-review', [
      reported({id: BROKEN.id, requirement: {id: 'R1', text}}),
    ]);

    expect(again?.requirement).toEqual({id: 'R1', text});
    expect(leftStandingTag(again!, () => true)).toBe(REASON_TAGS.anotherRun);
    expect(findingRow({}, again!).join('\n')).not.toContain(text);

    let questions = 0;

    run.context.call = async () => {
      questions += 1;

      return callResult({result: `BRIEF-REQUIRES: "${text}"`});
    };
    await admitRequirementBreaks(run.context, [again!]);

    expect(questions).toBe(1);
    expect(findingRow({}, again!).join('\n')).toContain(text);
  }
);

test('publishes no claim of a carried break before this run has checked it', () => {
  const text = 'the list keeps every row';
  const run = ownFixRun({findings: []});

  run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
  recordAt(run, run.context.preAuditHead, {
    findings: [{...BROKEN, requirement: {id: 'R1', text}}],
  });
  carryFixBreaks(run.context);
  const [carried] = run.context.state.findings;

  expect(carried?.requirement).toEqual({id: 'R1', text});
  expect(leftStandingTag(carried!, () => true)).toBe(REASON_TAGS.anotherRun);
  expect(findingRow({}, carried!).join('\n')).not.toContain(text);

  settleCarriedLeftovers(run.context.state, [carried!], {
    accepts: [],
    isAuthored: () => true,
  });

  expect(run.context.state.leftovers).toHaveLength(1);
  expect(run.context.state.leftovers[0]?.requirement).toBeUndefined();
});

test('starts no repair of a rare and harmless carried break whose claim the brief rejects', async () => {
  const text = 'the list keeps every row';
  const run = ownFixRun({findings: [], reviews: [[]]});
  const review = run.context.call;
  const marks = ownFixRecordFields({
    admittedAs: 'fix-break',
    isRareAndHarmless: true,
  } as Finding);

  run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
  run.context.call = async (spec) =>
    spec.kind === 'dispute' ?
      callResult({result: 'BRIEF-SILENT'})
    : review(spec);
  recordAt(run, run.context.preAuditHead, {
    findings: [{...BROKEN, ...marks, requirement: {id: 'R1', text}}],
  });
  carryFixBreaks(run.context);
  await run.run();

  expect(fixesOf(run)).toEqual([]);
  expect(run.context.state.findings).toMatchObject([
    {id: BROKEN.id, outcome: 'recorded'},
  ]);
});

test('repairs a rare and harmless carried break whose brief check failed to run', async () => {
  const text = 'the list keeps every row';
  const run = ownFixRun({findings: [], reviews: [[]]});
  const review = run.context.call;

  run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
  run.context.call = async (spec) =>
    spec.kind === 'dispute' ? callResult({isOk: false}) : review(spec);
  recordAt(run, run.context.preAuditHead, {
    findings: [
      {...BROKEN, rare_and_harmless: true, requirement: {id: 'R1', text}},
    ],
  });
  carryFixBreaks(run.context);
  await run.run();

  expect(fixesOf(run)).toEqual(['fix review own-fix-review-1#1']);
});

test('carries a Minor break a clean run listed into the next run', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {verdict: 'clean'});
  carryFixBreaks(run.context);

  expect(run.context.state.carriedBreaks).toMatchObject([{id: BROKEN.id}]);
});

test('neither a break a person accepted nor any other parked finding is carried', () => {
  const run = ownFixRun({});

  recordAt(run, run.context.preAuditHead, {
    findings: [
      BROKEN,
      {
        ...BROKEN,
        fix_break: undefined,
        id: 'first-review#1',
        outcome: 'open',
        severity: 'Major',
      },
    ],
  });
  run.context.state.everyAccept = [
    {
      finding: {...BROKEN, impact: '', isSecurity: false},
      reason: 'by design',
    } as unknown as Acceptance,
  ];
  carryFixBreaks(run.context);

  expect(run.context.state.findings).toEqual([]);
  expect(run.context.state.carriedBreaks).toEqual([]);
});
