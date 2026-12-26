/** A Minor the round's first fix already repaired: when the fixer's claim of it counts. */
import {describe, expect, test} from 'vitest';
import {FixAbandoned} from '../fix-abandoned.js';
import type {FixOutcome} from '../fix.js';
import {addFindings} from '../review.js';
import {fixRound} from '../run-repair.js';
import {runFlow} from '../run.js';
import type {Finding} from '../state.js';
import {commits, finding} from './fix-world.js';
import {byId} from './loop-harness.js';
import type {Harness} from './run-harness.js';
import {fixesOf, MAJOR, MINOR} from './run-harness.js';
import {entry, onOneLine, withRealFix} from './same-line-world.js';
import type {Round} from './same-line-world.js';

const takeBackFirstFix = ({steps}: Harness): void => {
  const {runFix: realFix} = steps;
  const abandoned: FixOutcome = {
    abandoned: new FixAbandoned('the gate failed', 'the gate failed'),
    after: 'head-1',
    before: 'head-1',
    heldOut: [],
    isCommitted: false,
  };

  steps.runFix = async (...args) =>
    args[1] === 'round' ? abandoned : realFix(...args);
};

describe('one defect raised as a Major and as a Minor, which the first fix repairs', () => {
  const both = {
    prReview: [onOneLine(MINOR)],
    reviews: {review: [onOneLine(MAJOR)]},
  };
  const major = {entries: [entry('review#1', 'fixed')]};
  const claimed = {changes: [], entries: [entry('pr-review#1', 'fixed')]};

  test('both settle in one round when the Minor leaves nothing to commit', async () => {
    const run = withRealFix(both, [major, claimed]);

    await runFlow(run.context, run.steps);

    expect(byId(run.context, 'pr-review#1')?.outcome).toBe('fixed');
    expect(fixesOf(run.log)).toEqual(['fix review', 'fix review-minors']);
    expect(commits(run.world)).toHaveLength(1);
  });

  test('both settle when that fix commits a repair of another Minor', async () => {
    const other = onOneLine({...MINOR, file: 'src/b.ts', summary: 'another'});
    const run = withRealFix({...both, prReview: [onOneLine(MINOR), other]}, [
      major,
      {
        changes: ['src/b.ts'],
        entries: [
          entry('pr-review#1', 'fixed'),
          {...entry('pr-review#2', 'fixed'), changed_paths: ['src/b.ts']},
        ],
      },
    ]);

    await runFlow(run.context, run.steps);

    expect(byId(run.context, 'pr-review#1')?.outcome).toBe('fixed');
    expect(byId(run.context, 'pr-review#2')?.outcome).toBe('fixed');
    expect(fixesOf(run.log)).toEqual(['fix review', 'fix review-minors']);
    expect(commits(run.world)).toHaveLength(2);
  });

  test('a file the first fix deleted never throws away the Minors’ fix', async () => {
    const deleted = onOneLine({...MINOR, file: 'src/old.ts'});
    const other = onOneLine({...MINOR, file: 'src/b.ts', summary: 'another'});
    const run = withRealFix({...both, prReview: [deleted, other]}, [
      major,
      {
        changes: ['src/b.ts'],
        entries: [
          {...entry('pr-review#1', 'fixed'), changed_paths: ['src/old.ts']},
          {...entry('pr-review#2', 'fixed'), changed_paths: ['src/b.ts']},
        ],
      },
    ]);

    run.world.gone.push('src/old.ts');
    run.world.fixChanged.push('src/old.ts');

    await runFlow(run.context, run.steps);

    expect(byId(run.context, 'pr-review#1')?.outcome).toBe('fixed');
    expect(byId(run.context, 'pr-review#2')?.outcome).toBe('fixed');
    expect(commits(run.world)).toHaveLength(2);
  });

  test('a Minor marked security stays open for the last round', async () => {
    const marked = onOneLine({
      ...MINOR,
      isFlaggedSecurity: false,
      isSecurity: true,
      isSecurityByWords: true,
    });
    const run = withRealFix({...both, prReview: [marked]}, [
      major,
      claimed,
      claimed,
    ]);

    await runFlow(run.context, run.steps);

    expect(byId(run.context, 'pr-review#1')?.outcome).not.toBe('fixed');
    expect(fixesOf(run.log)).toContain('fix last-round');
  });

  test('the fix review is handed the Minor and can reopen it', async () => {
    const run = withRealFix(both, [
      major,
      claimed,
      {entries: [entry('pr-review#1', 'fixed')]},
    ]);
    const {runReview} = run.steps;
    let handed: string | undefined;

    run.steps.runReview = async (context, call, range) => {
      if (call.step !== 'fix-review-1') return runReview(context, call, range);

      handed = context.effects.readFile(call.scope?.priorFindingsFile ?? '');

      return addFindings(context, call.step, [
        {
          file: 'src/a.ts',
          id: 'pr-review#1',
          line: 3,
          severity: 'Minor',
          summary: 'it still breaks',
        },
      ]);
    };
    await runFlow(run.context, run.steps);

    expect(handed).toContain('"pr-review#1"');
    expect(fixesOf(run.log)).toEqual([
      'fix review',
      'fix review-minors',
      'fix fix-review-1',
    ]);
    expect(byId(run.context, 'pr-review#1')?.notes).toContain(
      're-reported after its fix'
    );
  });

  type Case = {
    isFixReviewed?: boolean;
    minor?: Partial<Finding>;
    prepare?: (run: Harness) => void;
    rounds?: Round[];
  };

  // The last round, whose Minors' fix runs whatever came of the first.
  test.each<[string, Case, boolean]>([
    ['a fix review follows', {}, true],
    ['no fix review follows', {isFixReviewed: false}, false],
    [
      'the first fix was taken back',
      {prepare: takeBackFirstFix, rounds: [claimed]},
      false,
    ],
    ['the Minor is marked security', {minor: {isSecurity: true}}, false],
    [
      'the run holds a security finding',
      {
        prepare: ({context}) => {
          context.state.findings.push(
            finding({file: 'src/c.ts', id: 'review#2', isSecurity: true})
          );
        },
      },
      false,
    ],
    [
      'the Minor is carried from an accepted park',
      {
        prepare: ({context}) => {
          context.state.parkedIds = ['pr-review#1'];
        },
      },
      false,
    ],
  ])(
    'the briefing names the first fix’s files exactly when the claim counts: %s',
    async (
      _name,
      {isFixReviewed = true, minor, prepare, rounds = [major, claimed]},
      isCounted
    ) => {
      const run = withRealFix({}, rounds);
      const {context, steps} = run;
      const findings = [
        finding({...onOneLine(MAJOR), id: 'review#1'}),
        finding({...onOneLine(MINOR), id: 'pr-review#1', ...minor}),
      ];

      context.state.findings.push(...findings);
      prepare?.(run);
      await fixRound(
        {context, heldOut: [], isFixReviewed, isLastRound: true, steps},
        'round',
        findings
      );

      expect(run.offered()).toEqual(isCounted ? ['src/a.ts'] : []);
      expect(byId(context, 'pr-review#1')?.outcome === 'fixed').toBe(isCounted);
    }
  );
});

test('an offered claim no longer counts once the same fix raises a security finding', async () => {
  const run = withRealFix({}, [
    {entries: [entry('review#1', 'fixed')]},
    {
      changes: [],
      entries: [entry('pr-review#1', 'fixed')],
      raises: [finding({file: 'src/c.ts', id: 'review#2', isSecurity: true})],
    },
  ]);
  const {context, steps} = run;
  const findings = [
    finding({...onOneLine(MAJOR), id: 'review#1'}),
    finding({...onOneLine(MINOR), id: 'pr-review#1'}),
  ];

  context.state.findings.push(...findings);
  await fixRound(
    {context, heldOut: [], isFixReviewed: true, isLastRound: true, steps},
    'round',
    findings
  );

  expect(run.offered()).toEqual(['src/a.ts']);
  expect(byId(context, 'pr-review#1')?.outcome).toBe('open');
});
