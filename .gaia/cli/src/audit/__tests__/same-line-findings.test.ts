/** Two findings on one line, one from each review of a head: each keeps its own entry, and both go to the same fix round. */
import {describe, expect, test} from 'vitest';
import {acceptKey, numberStopping} from '../accept.js';
import type {Acceptance} from '../accept.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {runFix} from '../fix.js';
import type {FixOutcome} from '../fix.js';
import {addFindings} from '../review.js';
import {fixRound} from '../run-repair.js';
import {runFlow} from '../run.js';
import type {Finding} from '../state.js';
import type {Entries} from './fix-once.js';
import {
  AUDIT,
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import type {ScriptedCall} from './fix-world.js';
import {byId} from './loop-harness.js';
import type {Harness} from './run-harness.js';
import {fixesOf, harness, MAJOR, MINOR, stopOf} from './run-harness.js';

const entry = (id: string, disposition: string): Entries[number] => ({
  changed_paths: disposition === 'fixed' ? ['src/a.ts'] : [],
  disposition,
  finding_class: `defect/${id}`,
  reason: 'src/a.ts:3',
});

type Round = {changes?: string[]; entries: Entries};

/** A specialist run over the driver's own fix step, whose fixer answers `rounds` in order. */
const withRealFix = (
  script: Parameters<typeof harness>[0],
  rounds: Round[]
): Harness & {
  fixerCalls: () => number;
  /** The files the last fixer was told it may claim an earlier repair on. */
  offered: () => string[];
  world: ReturnType<typeof newWorld>;
} => {
  const run = harness(script);
  const world = newWorld({fixChanged: ['src/a.ts']});
  const effects = worldEffects(world);
  const {call, specs} = scriptedCalls(
    rounds.map((round): ScriptedCall => fixer(world, effects, round))
  );
  const {state} = run.context;

  Object.assign(run.context, flowContext(effects, call, {state}));
  run.context.isUnacceptedAuthored = ({id}) => !id.startsWith('accepted#');

  run.steps.runFix = async (context, label, ...rest) => {
    run.log.push(`fix ${label}`);

    return runFix(context, label, ...rest);
  };

  return {
    ...run,
    fixerCalls: () => specs.length,
    offered: () => {
      const {round} = state.fixes.at(-1) ?? {round: 0};
      const file = effects.files.get(`${AUDIT}/fix-${round}/dispositions.json`);
      const {entries} = JSON.parse(file ?? '{"entries": []}') as {
        entries: {earlier_fix_paths?: string[]}[];
      };

      return entries.flatMap((held) => held.earlier_fix_paths ?? []);
    },
    world,
  };
};

const onOneLine = (overrides: Partial<Finding>): Partial<Finding> => ({
  file: 'src/a.ts',
  line: 3,
  ...overrides,
});

const accept = (): Acceptance => {
  const [parked] = numberStopping([
    finding({outcome: 'scope-exceeded', summary: 'the accepted defect'}),
  ]);

  if (parked === undefined) throw new Error('nothing to accept');

  return {finding: parked, reason: 'by design'};
};

describe('an accepted defect one review repeats as a Minor, on the line of a new Major the other raises', () => {
  const repeated = onOneLine({
    ...MINOR,
    id: acceptKey(accept()),
    summary: 'the accepted defect in other words',
  });
  const raised = onOneLine({...MAJOR, summary: 'a new defect'});

  test.each([
    ['the first review repeats it', [repeated], [raised], 'pr-review#1'],
    ['the PR review repeats it', [raised], [repeated], 'review#1'],
  ])(
    'the accept never settles the new Major: %s',
    async (_name, review, prReview, id) => {
      // The driver asks an idle fixer once more.
      const declined = {changes: [], entries: [entry(id, 'cannot_fix')]};
      const run = withRealFix(
        {judge: {[id]: {decision: 'park'}}, prReview, reviews: {review}},
        [declined, declined]
      );

      run.context.state.everyAccept = [accept()];

      await expect(stopOf(run)).resolves.toMatchObject({verdict: 'parked'});
      expect(run.fixerCalls()).toBe(2);
      expect(byId(run.context, id)).toMatchObject({
        outcome: 'open',
        summary: 'a new defect',
      });
    }
  );
});

describe('one defect both reviews raise and one change repairs', () => {
  test.each([
    ['two Majors', MAJOR, MAJOR],
    ['two Minors', MINOR, MINOR],
  ])('%s settle in one fix', async (_name, first, second) => {
    const run = withRealFix(
      {
        prReview: [onOneLine(second)],
        reviews: {review: [onOneLine(first)]},
      },
      [
        {
          entries: [entry('review#1', 'fixed'), entry('pr-review#1', 'fixed')],
        },
      ]
    );

    await runFlow(run.context, run.steps);

    expect(
      run.context.state.findings.map(({id, outcome}) => [id, outcome])
    ).toEqual([
      ['review#1', 'fixed'],
      ['pr-review#1', 'fixed'],
    ]);
    expect(run.fixerCalls()).toBe(1);
    expect(commits(run.world)).toHaveLength(1);
  });
});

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
      'the run holds another security finding',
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

test('both reviews that echo one accept’s key hold one entry, never two under it', () => {
  const run = withRealFix({}, []);
  const {context} = run;
  const echoed = {
    file: 'src/a.ts',
    id: acceptKey(accept()),
    line: 3,
    severity: 'Minor',
    summary: 'the accepted defect in other words',
  };

  context.state.everyAccept = [accept()];
  addFindings(context, 'review', [echoed, {...echoed, line: 9}]);
  addFindings(context, 'pr-review', [echoed]);

  expect(context.state.findings.map(({id}) => id)).toEqual([
    echoed.id,
    'review#1',
  ]);
});
