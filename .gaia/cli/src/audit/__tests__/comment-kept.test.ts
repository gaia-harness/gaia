import {describe, expect, test} from 'vitest';
import {numberStopping} from '../accept.js';
import type {Acceptance} from '../accept.js';
import {deferredSection} from '../comment-deferred.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {renderComment} from '../comment.js';
import type {AuditSummary} from '../comment.js';
import {settleCarriedLeftovers} from '../leftover-settle.js';
import {REASON_TAGS} from '../reason-tags.js';
import {emptyAuditState} from '../state.js';
import type {Finding} from '../state.js';
import {publishedRecord} from './accept-heads-world.js';
import {finding, prosePlan, summary} from './comment-fixtures.js';
import {FOLDER} from './publish-world.js';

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

describe('a parked finding that breaks a stated requirement', () => {
  const broken = finding({
    requirement: {id: 'Q1', text: 'Writes never race.'},
    severity: 'Major',
    summary: MAJOR.finding.summary,
  });

  test('keeps the requirement through the accept into its kept row', () => {
    const [stopping] = numberStopping([broken]);

    expect(cleanRerun([{finding: stopping!, reason: 'by design'}])).toContain(
      '**Requirement:** "Writes never race."'
    );
  });

  test('records no requirement for a security finding', () => {
    expect(
      numberStopping([{...broken, isSecurity: true}])[0]
    ).not.toHaveProperty('requirement');
  });
});

describe('an accepted security finding no run raised again', () => {
  test('is counted, so the summary never says nothing is left', () => {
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

const publishedComment = (overrides: Partial<AuditSummary>): string =>
  publishedRecord(overrides).files.get(`${FOLDER}/pr-comment.md`) ?? '';

const securityWorded = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    file: 'src/plain.ts',
    isFlaggedSecurity: false,
    isSecurity: true,
    outcome: 'recorded',
    severity: 'Major',
    summary: 'The reader trusts an unsigned name.',
    ...overrides,
  });

const flaggedHole = (overrides: Partial<Finding> = {}): Finding =>
  securityWorded({
    file: 'src/flagged.ts',
    id: 'review#2',
    isFlaggedSecurity: true,
    ...overrides,
  });

describe('an earlier run’s finding a prose run lists as a public leftover', () => {
  test('is not also counted as a diverted security finding', () => {
    const prior = {severity: 'Minor', summary: 'The reader is slow.'} as const;
    const comment = publishedComment({
      findings: [flaggedHole({outcome: 'fixed'})],
      leftovers: [
        {
          ...prior,
          class: 'audit-recorded',
          line: 0,
          path: 'src/plain.ts',
          tag: REASON_TAGS.anotherRun,
        },
      ],
      tier: prosePlan([
        {...prior, file: 'src/plain.ts', id: 'review#1', outcome: 'recorded'},
      ]),
    });

    expect(comment).toContain('The reader is slow.');
    expect(comment).toContain(
      'Diverted security findings: 1 (recorded locally, not shown).'
    );
  });
});

describe('accepting a finding marked security', () => {
  const words = 'The reader trusts an unsigned name.';
  const other = 'X races Y.';

  test.each<[string, string, boolean]>([
    ['only by its words', 'src/plain.ts', true],
    ['by its file', 'src/flagged.ts', false],
  ])(
    'marked %s, withholds its words and leaves another accept on its file shown: %s',
    (_name, file, isShown) => {
      const marked = securityWorded({file, summary: words});
      const unmarked = securityWorded({
        file,
        id: 'review#3',
        isSecurity: false,
        summary: other,
      });
      // The finding whose words mark it is in the run but never accepted, so
      // only the marked finding's own accept can withhold those words.
      const accepts = numberStopping(
        [marked, unmarked],
        [flaggedHole({outcome: 'fixed', summary: words}), marked, unmarked]
      ).map((entry) => ({finding: entry, reason: 'by design'}));
      const comment = publishedComment({accepted: accepts, findings: []});

      expect(accepts.map(({finding: entry}) => entry.summary)).toContain(words);
      expect(comment).toContain('(recorded locally)');
      expect(comment).not.toContain('unsigned name');
      expect(comment.includes(other)).toBe(isShown);
    }
  );
});

describe('an accepted finding the summary withholds on a parked run', () => {
  const accepted = {
    ...MAJOR,
    finding: {...MAJOR.finding, file: 'src/flagged.ts'},
  };
  const raisedAgain = finding({
    file: 'src/flagged.ts',
    id: 'review#5',
    isFlaggedSecurity: false,
    isSecurity: true,
    line: MAJOR.finding.line,
    severity: 'Major',
    summary: MAJOR.finding.summary,
  });

  test.each<[string, Finding['outcome'], boolean]>([
    // The refuted list hides it, so nothing else says it is still there.
    ['refuted', 'refuted', true],
    ['left unfixed, which the diverted count holds', 'recorded', false],
  ])(
    'raised again and %s, is in the kept count: %s',
    (_name, outcome, isKept) => {
      const comment = publishedComment({
        everyAccept: [accepted],
        findings: [flaggedHole(), {...raisedAgain, outcome}],
        headAccepts: [],
        verdict: 'parked',
      });

      expect(comment).not.toContain('X races Y.');
      expect(comment).toContain('Diverted security findings: 2');
      expect(comment.includes('Kept by decision: a security finding')).toBe(
        isKept
      );
    }
  );
});

describe('an accepted finding this run’s security finding repeats on another file', () => {
  test('is in the kept count beside that finding', () => {
    const comment = publishedComment({
      everyAccept: [MAJOR],
      findings: [flaggedHole({summary: MAJOR.finding.summary})],
      headAccepts: [],
    });

    expect(comment).not.toContain('X races Y.');
    expect(comment).toContain('Diverted security findings: 1, 1 not fixed');
    expect(comment).toContain('Kept by decision: a security finding');
  });
});

describe('an accepted security finding a later run raises again unflagged', () => {
  test.each<[string, boolean, Partial<Finding>]>([
    ['left standing, which the diverted count holds', false, {}],
    ['on another file, which is another problem', true, {file: 'src/b.ts'}],
    ['refuted', true, {outcome: 'refuted'}],
  ])('%s: is in the kept count: %s', (_name, isKept, overrides) => {
    const comment = publishedComment({
      everyAccept: [SECURITY],
      findings: [
        securityWorded({
          file: SECURITY.finding.file,
          isSecurity: false,
          summary: SECURITY.finding.summary,
          ...overrides,
        }),
      ],
      headAccepts: [],
    });

    expect(comment).not.toContain('X races Y.');
    expect(comment).toContain('Diverted security findings: 1');
    expect(comment.includes('Kept by decision: a security finding')).toBe(
      isKept
    );
  });
});
