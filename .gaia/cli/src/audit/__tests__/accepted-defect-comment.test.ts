/**
 * Whether the summary comment gives a defect a person accepted its
 * `Kept by decision` row, counts it as a security finding, or drops it.
 */
import {describe, expect, test} from 'vitest';
import type {Acceptance} from '../accept.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {renderComment} from '../comment.js';
import {REASON_TAGS} from '../reason-tags.js';
import type {RecordFinding} from '../record.js';
import type {Finding} from '../state.js';
import {MAJOR, raised, worded} from './accept-heads-world.js';
import {prosePlan, summary} from './comment-fixtures.js';

describe('an accept on a file where a person accepted a security finding', () => {
  const security = {
    ...MAJOR,
    finding: {
      ...MAJOR.finding,
      id: 'review#9',
      isSecurity: true,
      summary: 'The reader trusts an unsigned name.',
    },
  };

  const cleanRerun = (accepts: Acceptance[]): string =>
    renderComment(
      summary({
        accepted: [security],
        everyAccept: accepts,
        headAccepts: [security],
      })
    );

  test('is counted, not shown, on the rerun the accept ends', () => {
    const comment = cleanRerun([MAJOR, security]);

    expect(comment).not.toContain(MAJOR.finding.summary);
    expect(comment).not.toContain(MAJOR.impact);
    expect(comment).toContain('Kept by decision: 2 security findings');
  });

  test('is not counted when this run lists it as a kept leftover', () => {
    const again = raised({outcome: 'recorded', summary: MAJOR.finding.summary});
    const comment = renderComment(
      summary({
        everyAccept: [MAJOR, security],
        findings: [again],
        headAccepts: [],
        leftovers: [
          {
            class: 'audit-recorded',
            line: again.line ?? 0,
            path: again.file,
            severity: again.severity,
            summary: again.summary,
            tag: REASON_TAGS.kept,
          },
        ],
      })
    );

    expect(comment).toContain('X races Y.<br>Kept by decision');
    expect(comment).toContain('Kept by decision: a security finding (');
  });

  test('keeps its row when it is on another file', () => {
    const elsewhere = {
      ...MAJOR,
      finding: {...MAJOR.finding, file: 'src/other.ts'},
    };

    expect(cleanRerun([elsewhere, security])).toContain(
      'X races Y.<br>Kept by decision'
    );
  });
});

describe('an accepted defect this run raised as security with another fix sentence', () => {
  test('is counted once', () => {
    const comment = renderComment(
      summary({
        everyAccept: [MAJOR],
        findings: [
          raised({
            isSecurity: true,
            outcome: 'recorded',
            summary: 'X races Y. Fix: take the lock.',
          }),
        ],
        headAccepts: [],
      })
    );

    expect(comment).toContain('Diverted security findings: 1, 1 not fixed');
    expect(comment).not.toContain('Kept by decision');
  });
});

test('an accepted security finding that states nothing is counted beside another that states nothing', () => {
  const comment = renderComment(
    summary({
      everyAccept: [
        {...MAJOR, finding: {...MAJOR.finding, isSecurity: true, summary: ''}},
      ],
      findings: [raised({isSecurity: true, outcome: 'recorded', summary: ''})],
      headAccepts: [],
    })
  );

  expect(comment).toContain('Diverted security findings: 1, 1 not fixed');
  expect(comment).toContain('Kept by decision: a security finding (');
});

describe('an accepted defect an earlier run fixed', () => {
  const prior = (overrides: Partial<RecordFinding> = {}): RecordFinding => ({
    file: MAJOR.finding.file,
    id: 'review#5',
    outcome: 'fixed',
    severity: 'Critical',
    summary: MAJOR.finding.summary,
    ...overrides,
  });

  const proseRun = (
    priors: RecordFinding[],
    findings: Finding[] = [],
    at: string | undefined = '2026-01-01T00:00:00Z'
  ): string =>
    renderComment(
      summary({
        everyAccept: [{...MAJOR, ...(at === '' ? {} : {at})}],
        findings,
        headAccepts: [],
        tier: prosePlan(priors),
      })
    );

  test('gets no kept row on a later narrow run', () => {
    const comment = proseRun([prior()]);

    expect(comment).not.toContain('Kept by decision');
    expect(comment).toContain(NO_RESIDUALS);
  });

  test('gets no kept row when the fix worded the accepted contradiction another way', () => {
    expect(
      renderComment(
        summary({
          everyAccept: [
            {
              ...MAJOR,
              at: '2026-01-01T00:00:00Z',
              finding: {...MAJOR.finding, summary: worded('one')},
            },
          ],
          findings: [],
          headAccepts: [],
          tier: prosePlan([prior({summary: worded('two')})]),
        })
      )
    ).not.toContain('Kept by decision');
  });

  test.each([
    ['after the fix, since the fix did not hold', '2026-01-03T00:00:00Z'],
    ['at a time nothing recorded', ''],
  ])('keeps its kept row when it was accepted %s', (_name, at) => {
    expect(proseRun([prior()], [], at)).toContain(
      'X races Y.<br>Kept by decision'
    );
  });

  test.each<[string, RecordFinding[], Finding[]]>([
    [
      'the same words also stand unfixed in the record',
      [prior(), prior({id: 'review#6', outcome: 'scope-exceeded'})],
      [],
    ],
    [
      'this run raised it again',
      [prior()],
      [raised({id: 'review#7', outcome: 'refuted'})],
    ],
    ['the fix was on another file', [prior({file: 'src/other.ts'})], []],
  ])('keeps its kept row when %s', (_name, priors, findings) => {
    expect(proseRun(priors, findings)).toContain(
      'X races Y.<br>Kept by decision'
    );
  });
});
