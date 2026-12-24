/**
 * A security finding's words stay out of the summary comment wherever they come
 * back: on another file, under another list, or on a later run a person's
 * accept is all that remembers it by. Whatever is withheld is still counted.
 */
import {describe, expect, test} from 'vitest';
import type {Acceptance} from '../accept.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import type {AuditSummary} from '../comment.js';
import {runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {
  deferByDriver,
  isFixableMinor,
  parkOnAuthoredLeftStanding,
} from '../minor-rubric.js';
import {REASON_TAGS} from '../reason-tags.js';
import type {RecordFinding} from '../record.js';
import {addFindings} from '../review.js';
import type {Finding} from '../state.js';
import {publishedRecord, RECORD} from './accept-heads-world.js';
import {finding, prosePlan} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import {FOLDER, HEAD} from './publish-world.js';

const WORDS = 'The reader trusts an unsigned name.';

const plain = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    failureScenario: 'A renamed entry is read as another.',
    file: 'src/plain.ts',
    id: 'review#1',
    isFlaggedSecurity: false,
    outcome: 'recorded',
    severity: 'Minor',
    summary: WORDS,
    ...overrides,
  });

const flagged = (overrides: Partial<Finding> = {}): Finding =>
  plain({
    file: 'src/flagged.ts',
    id: 'review#2',
    isFlaggedSecurity: true,
    isSecurity: true,
    ...overrides,
  });

// Accepted on an earlier head as a requirement conflict, so it settles nothing
// on this one.
const ACCEPTED: Acceptance = {
  finding: {
    file: 'src/flagged.ts',
    id: 'review#2',
    isConflict: true,
    isSecurity: true,
    number: 1,
    severity: 'Major',
    summary: WORDS,
  },
  reason: 'by design',
};

const SECURITY_RECORD = RECORD.replace(`record-${HEAD}`, 'security-12');

const publishedComment = (overrides: Partial<AuditSummary>): string =>
  publishedRecord(overrides).files.get(`${FOLDER}/pr-comment.md`) ?? '';

const context = () =>
  flowContext(fakeEffects({onRun: () => ok(`${HEAD}\n`)}), async () => {
    throw new Error('no model call');
  });

describe('a finding that states a security finding’s problem in another file', () => {
  test.each([
    ['the same words', WORDS],
    ['another fix sentence', `${WORDS} Fix: check the signature.`],
    ['other spacing', WORDS.replaceAll(' ', '\n  ')],
  ])('with %s, is security as it enters the run', (_name, words) => {
    const added = addFindings(context(), 'review', [
      {
        file: 'src/flagged.ts',
        security: true,
        summary: `${WORDS} Fix: refuse it.`,
      },
      {file: 'src/plain.ts', summary: words},
    ]);

    expect(added.map(({isSecurity}) => isSecurity)).toEqual([true, true]);
  });

  test('with other words, keeps its own flag', () => {
    const [, other] = addFindings(context(), 'review', [
      {file: 'src/flagged.ts', security: true, summary: WORDS},
      {file: 'src/plain.ts', summary: 'The reader is slow.'},
    ]);

    expect(other?.isSecurity).toBe(false);
  });

  test('with no summary on either, keeps its own flag', () => {
    const [, other] = addFindings(context(), 'review', [
      {file: 'src/flagged.ts', security: true},
      {file: 'src/plain.ts'},
    ]);

    expect(other?.isSecurity).toBe(false);
  });

  test('as a sibling a fixer reported, is security as it enters the run', () => {
    const [, sibling] = addFindings(context(), 'review', [
      {file: 'src/flagged.ts', security: true, summary: WORDS},
      {
        file: 'src/plain.ts',
        summary: `the same defect as sibling#1: the same defect as review#1: ${WORDS}`,
      },
    ]);

    expect(sibling?.isSecurity).toBe(true);
  });

  test.each<[string, Partial<Finding>, boolean]>([
    ['in another file', {}, true],
    ['in the same file', {file: 'src/flagged.ts'}, false],
    ['flagged itself', {isFlaggedSecurity: true}, false],
  ])(
    'when an authored Minor %s, is fixed in the run: %s',
    (_name, overrides, expected) => {
      const run = context();
      const minor = plain({isSecurity: true, outcome: 'open', ...overrides});

      run.isUnacceptedAuthored = () => true;
      run.state.findings = [flagged(), minor];

      expect(isFixableMinor(run, minor)).toBe(expected);
    }
  );

  test('gets its row back once the security finding is refuted', () => {
    const run = context();

    run.state.findings = [flagged({outcome: 'refuted'}), plain()];
    settleLeftovers(run);

    expect(run.state.leftovers).toMatchObject([{path: 'src/plain.ts'}]);
  });

  test('is counted, not shown', () => {
    const comment = publishedComment({findings: [flagged(), plain()]});

    expect(comment).not.toContain('unsigned name');
    expect(comment).toContain('Diverted security findings: 2, 2 not fixed');
  });
});

describe('what a fixer reports beside a finding marked security', () => {
  test.each<[string, boolean, Partial<Finding>]>([
    ['only by its words', false, {}],
    ['by its file', true, {file: 'src/flagged.ts'}],
    ['by its own flag', true, {isFlaggedSecurity: true}],
  ])(
    '%s, a sibling takes a flag of its own: %s',
    async (_name, expected, overrides) => {
      const world = newWorld();
      const effects = worldEffects(world);
      const {call} = scriptedCalls([
        fixer(world, effects, {
          entries: [
            {
              changed_paths: ['src/plain.ts'],
              disposition: 'fixed',
              siblings: ['src/sibling.ts'],
              stale_references: ['src/stale.ts'],
            },
          ],
        }),
      ]);
      const run = flowContext(effects, call);
      const origin = plain({
        category: 'defect',
        isSecurity: true,
        outcome: 'open',
        severity: 'Major',
        ...overrides,
      });

      run.state.findings = [flagged(), origin];
      await runFix(run, 'round-1', [origin]);

      expect(
        run.state.findings
          .filter(({source}) => source === 'sibling')
          .map(({file, isFlaggedSecurity}) => [file, isFlaggedSecurity])
      ).toEqual([
        ['src/sibling.ts', expected],
        // It repeats none of the words, so only a flag withholds it.
        ['src/stale.ts', true],
      ]);
    }
  );
});

describe('words a person accepted as security on an earlier head', () => {
  const everyAccept = [ACCEPTED];

  test('mark a finding security as it enters the run, before any stop names it', () => {
    const run = context();

    run.state.everyAccept = everyAccept;

    expect(
      addFindings(run, 'review', [{file: 'src/plain.ts', summary: WORDS}])
    ).toMatchObject([{isSecurity: true}]);
  });

  test('still mark one when the branch changes what records an accept', () => {
    const run = context();

    run.state.isAcceptUnavailable = true;
    run.state.withheldAccepts = everyAccept;

    expect(
      addFindings(run, 'review', [{file: 'src/plain.ts', summary: WORDS}])
    ).toMatchObject([{isSecurity: true}]);
  });

  test('leave no row for a finding that settles as a leftover', () => {
    const run = context();

    run.state.everyAccept = everyAccept;
    run.state.findings = [plain({outcome: 'open'})];
    settleLeftovers(run);

    expect(run.state.leftovers).toEqual([]);
  });

  test.each<[string, Partial<AuditSummary>]>([
    [
      'a leftover',
      {
        findings: [plain()],
        leftovers: [
          {
            class: 'audit-recorded',
            impact: 'A renamed entry is read as another.',
            line: 4,
            path: 'src/plain.ts',
            severity: 'Minor',
            summary: WORDS,
            tag: REASON_TAGS.anotherRun,
          },
        ],
      },
    ],
    [
      'a deferred finding',
      {
        findings: [
          plain({
            deferral: {by: 'driver', criterion: 5, reason: 'too late'},
            outcome: 'deferred',
          }),
        ],
      },
    ],
    ['an unfixed finding of a park', {findings: [plain()], verdict: 'parked'}],
    [
      'a refuted finding of a park',
      {findings: [plain({outcome: 'refuted'})], verdict: 'parked'},
    ],
    [
      'a finding settled under an echoed key',
      {findings: [plain({echoedAccept: 'Another defect.'})]},
    ],
  ])('stay out of the comment as %s, and are counted', (_name, overrides) => {
    const comment = publishedComment({everyAccept, ...overrides});

    expect(comment).not.toContain('unsigned name');
    expect(comment).not.toContain('renamed entry');
    expect(comment).toContain('Diverted security findings: 1');
  });

  test.each<[string, Partial<RecordFinding>]>([
    ['deferred', {outcome: 'deferred'}],
    ['on the description', {file: 'PR body', outcome: 'recorded'}],
  ])(
    'stay out as a finding an earlier run left %s, and are counted',
    (_name, overrides) => {
      const {files} = publishedRecord({
        everyAccept,
        tier: prosePlan([
          {
            file: 'src/plain.ts',
            id: 'review#1',
            severity: 'Minor',
            summary: WORDS,
            ...overrides,
          },
        ]),
      });
      const comment = files.get(`${FOLDER}/pr-comment.md`);

      // The count says the detail is recorded locally.
      expect(files.get(SECURITY_RECORD)).toContain(WORDS);
      expect(comment).not.toContain('unsigned name');
      expect(comment).toContain('Diverted security findings: 1, 1 not fixed');
      expect(comment).not.toContain(NO_RESIDUALS);
    }
  );

  test('leave a finding with other words its row', () => {
    expect(
      publishedComment({
        everyAccept,
        findings: [plain({summary: 'The reader is slow.'})],
        verdict: 'parked',
      })
    ).toContain('The reader is slow.');
  });
});

describe('an earlier run’s finding a prose run’s fixed security finding covers', () => {
  test('is counted, so the comment never says nothing is left', () => {
    const comment = publishedComment({
      findings: [flagged({outcome: 'fixed'})],
      tier: prosePlan([
        {
          file: 'src/plain.ts',
          id: 'review#1',
          outcome: 'recorded',
          severity: 'Minor',
          summary: WORDS,
        },
      ]),
    });

    expect(comment).toContain('Diverted security findings: 2, 1 not fixed');
    expect(comment).not.toContain(NO_RESIDUALS);
  });

  test('counts a deferred finding the security finding does not cover', () => {
    const comment = publishedComment({
      findings: [flagged({outcome: 'fixed'})],
      tier: prosePlan([
        {
          file: 'src/plain.ts',
          id: 'review#1',
          outcome: 'deferred',
          severity: 'Minor',
          summary: 'The reader is slow.',
        },
      ]),
    });

    expect(comment).toContain('Diverted security findings: 2, 1 not fixed');
    expect(comment).not.toContain(NO_RESIDUALS);
  });
});

const isAuthored = (entry: Finding): boolean => entry.id === 'review#1';

describe('a Minor marked security only by repeating a finding’s words', () => {
  test('is never deferred in the full loop, so the run parks on it', () => {
    const run = context();
    const minor = plain({isSecurity: true, outcome: 'open'});

    run.loop = {isAuthored, isUnacceptedAuthored: isAuthored};
    run.state.findings = [flagged({outcome: 'fixed'}), minor];
    deferByDriver(run, [minor], 'after-last-round');

    expect(minor.outcome).toBe('open');
    expect(() => {
      parkOnAuthoredLeftStanding(run, isAuthored);
    }).toThrow('neither fixed nor deferred');
  });

  test('parks the run when it was deferred before the words were raised', () => {
    const run = context();
    const minor = plain({outcome: 'deferred'});

    run.loop = {isAuthored, isUnacceptedAuthored: isAuthored};
    run.state.findings = [flagged({outcome: 'fixed'}), minor];

    expect(() => {
      settleLeftovers(run);
    }).toThrow('neither fixed nor deferred');
  });
});
