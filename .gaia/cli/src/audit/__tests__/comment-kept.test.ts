import {describe, expect, test} from 'vitest';
import type {Acceptance} from '../accept.js';
import {deferredSection} from '../comment-deferred.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {renderComment} from '../comment.js';
import {settleCarriedLeftovers} from '../leftover-settle.js';
import {emptyAuditState} from '../state.js';
import {finding, summary} from './comment-fixtures.js';

const MAJOR: Acceptance = {
  finding: {
    file: 'src/a.ts',
    id: 'review#3',
    isSecurity: false,
    line: 4,
    number: 1,
    severity: 'Major',
    summary: 'X races Y.',
  },
  impact: 'Two writers corrupt the ledger.',
  reason: 'by design',
};

const SECURITY: Acceptance = {
  finding: {...MAJOR.finding, id: 'review#4', isSecurity: true},
  reason: 'by design',
};

// A clean rerun that read every head's accepts as rulings and raised none
// of them again.
const cleanRerun = (everyAccept: Acceptance[]) =>
  renderComment(summary({everyAccept, headAccepts: [], verdict: 'clean'}));

describe('a kept row from an earlier head’s accept', () => {
  test('is listed with the recorded impact', () => {
    const comment = cleanRerun([MAJOR]);

    expect(comment).toContain(
      '- 🔴 **Major** · X races Y.<br>Kept by decision'
    );
    expect(comment).toContain('**Impact:** Two writers corrupt the ledger.');
    expect(comment).toContain('  `src/a.ts:4`');
  });
});

describe('an accepted security finding no run raised again', () => {
  test('is counted, so the comment never says nothing is left', () => {
    const comment = cleanRerun([SECURITY]);

    expect(comment).toContain('Kept by decision: a security finding');
    expect(comment).not.toContain(NO_RESIDUALS);
  });
});

describe('a deferred finding a person accepted', () => {
  const deferred = finding({
    file: MAJOR.finding.file,
    id: 'review#9',
    line: MAJOR.finding.line,
    outcome: 'deferred',
    severity: 'Minor',
    summary: MAJOR.finding.summary,
  });

  test('gets the kept row and no debt-keyed deferred row', () => {
    const comment = renderComment(
      summary({
        everyAccept: [MAJOR],
        findings: [deferred],
        headAccepts: [],
        verdict: 'clean',
      })
    );

    expect(comment).toContain('X races Y.<br>Kept by decision');
    expect(comment).not.toContain('class=audit-deferred');
  });
});

describe('a deferred row rebuilt from an earlier run’s record', () => {
  test('shows the recorded failure scenario as its impact', () => {
    expect(
      deferredSection(
        [],
        [
          {
            failure_scenario: 'A stale lock aborts the fix.',
            file: 'src/b.ts',
            id: 'review#2',
            line: 7,
            outcome: 'deferred',
            severity: 'Minor',
            summary: 'A lock can go stale.',
          },
        ]
      ).join('\n')
    ).toContain('**Impact:** A stale lock aborts the fix.');
  });
});

describe('an accepted finding a parked run refuted', () => {
  test('is listed once, under Refuted, with no kept row', () => {
    const comment = renderComment(
      summary({
        everyAccept: [MAJOR],
        findings: [
          finding({
            file: MAJOR.finding.file,
            id: 'review#5',
            line: MAJOR.finding.line,
            outcome: 'refuted',
            refutation: {by: 'Challenger', reason: 'The lock is gone.'},
            severity: 'Major',
            summary: MAJOR.finding.summary,
          }),
        ],
        headAccepts: [],
        verdict: 'parked',
      })
    );

    expect(comment.split('· X races Y.')).toHaveLength(2);
    expect(comment).toContain('### Refuted');
    expect(comment).not.toContain('Kept by decision');
  });
});

describe('a carried Minor on a rerun a person’s accepts end', () => {
  const minor = finding({
    file: 'src/b.ts',
    id: 'review#8',
    line: 7,
    outcome: 'open',
    severity: 'Minor',
    summary: 'a nit',
  });

  test.each([
    ['the full loop defers an authored one', true, 'deferred', 0],
    ['any other flow records it as a leftover', false, 'recorded', 1],
  ] as const)('%s', (_name, isLoop, outcome, leftoverCount) => {
    const state = emptyAuditState();

    settleCarriedLeftovers(state, [minor], {
      accepts: [],
      isAuthored: () => true,
      isLoop,
    });

    expect(state.findings.map((each) => each.outcome)).toEqual([outcome]);
    expect(state.findings[0]?.isAuthored).toBe(true);
    expect(state.leftovers).toHaveLength(leftoverCount);
  });

  test('a leftover keeps the commit its line counts in, so its title can link', () => {
    const state = emptyAuditState();
    const raisedAt = 'b'.repeat(40);

    settleCarriedLeftovers(state, [{...minor, raisedAt}], {
      accepts: [],
      isAuthored: () => true,
    });

    expect(state.leftovers).toMatchObject([{raisedAt}]);
  });

  test('the full loop marks a deferred one authored and notes its criterion', () => {
    const state = emptyAuditState();

    settleCarriedLeftovers(state, [minor], {
      accepts: [],
      isAuthored: () => true,
      isLoop: true,
    });

    expect(state.findings[0]?.isAuthored).toBe(true);
    expect(state.findings[0]?.notes.at(-1)).toMatch(/^deferred \(criterion /);
  });
});
