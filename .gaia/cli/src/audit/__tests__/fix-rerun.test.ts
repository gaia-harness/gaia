import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {FixAbandoned} from '../fix-abandoned.js';
import {nextRerun} from '../fix-rerun.js';
import type {RerunReason} from '../fix-rerun.js';
import {runFix} from '../fix.js';
import type {Finding} from '../state.js';
import {namingE, second, third, treeWorld} from './fix-drop-world.js';
import type {World} from './fix-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  scriptedCalls,
} from './fix-world.js';

type Effects = ReturnType<typeof treeWorld>['effects'];

type FixerEntry = NonNullable<
  NonNullable<Parameters<typeof fixer>[2]>['entries']
>[number];

const DROPPED = 'defect/review#2';

// A file an earlier fix of the same round changed.
const EARLIER_PATH = 'src/e.ts';

/** A fixer call whose two fixes share src/a.ts, the second reaching past its budget to src/c.ts. */
const overrunsOnSharedFile = (
  world: World,
  effects: Effects,
  otherEntries: FixerEntry[] = []
) =>
  fixer(world, effects, {
    changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
    entries: [
      {changed_paths: ['src/a.ts'], disposition: 'fixed'},
      {
        changed_paths: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        disposition: 'fixed',
        finding_class: DROPPED,
      },
      ...otherEntries,
    ],
  });

const keptFix = {changed_paths: ['src/a.ts'], disposition: 'fixed'};

const chargedEntry = (...paths: string[]) => ({
  changed_paths: paths,
  disposition: 'fixed',
  finding_class: DROPPED,
});

const roundOf = (
  targets: Finding[],
  secondRound: (
    world: World,
    effects: Effects
  ) => Parameters<typeof scriptedCalls>[0],
  {
    duringFirst,
    otherEntries,
  }: {
    /** Runs as the first round's fixer edits. */
    duringFirst?: (world: World) => void;
    otherEntries?: FixerEntry[];
  } = {}
) => {
  const {effects, world} = treeWorld({pullRequestChanged: ['src/a.ts']});
  const overruns = overrunsOnSharedFile(world, effects, otherEntries);
  const {call, specs} = scriptedCalls([
    (spec) => {
      duringFirst?.(world);

      return overruns(spec);
    },
    ...secondRound(world, effects),
  ]);
  const context = flowContext(effects, call);
  const opened: string[][] = [];

  return {
    context,
    effects,
    opened,
    run: runFix(context, 'round-1', targets, {
      beforeFixer: async (sent) => {
        opened.push(sent.map(({id}) => id));
      },
      earlierPathsOf: () => [EARLIER_PATH],
    }),
    specs,
    world,
  };
};

describe('one fix past its budget beside another fix', () => {
  test('is left out, and the round runs again and commits the others', async () => {
    const targets = [finding(), second()];
    const {context, effects, opened, run, world} = roundOf(
      targets,
      (repository, files) => [
        fixer(repository, files, {changes: ['src/a.ts'], entries: [keptFix]}),
      ]
    );

    await expect(run).resolves.toMatchObject({
      before: 'head-1',
      isCommitted: true,
    });
    await expect(run).resolves.not.toHaveProperty('abandoned');
    expect(targets.map(({outcome}) => outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(commits(world)).toHaveLength(1);
    // The findings' direction is judged once, before any fixer.
    expect(opened).toEqual([['review#1', 'review#2']]);
    const briefing = effects.files.get('/audit/fix-2/dispositions.json');

    expect(briefing).not.toContain('review#2');
    // The rerun may still claim a repair an earlier fix of the round made.
    expect(briefing).toContain(EARLIER_PATH);
    expect(context.state.tests.join('\n')).toContain(
      'the round ran again without the fix past its scope budget'
    );
  });

  test('is left out beside a finding the fixer returned as too wide', async () => {
    const targets = [finding(), second(), third()];
    const {effects, run, world} = roundOf(
      targets,
      (repository, files) => [
        fixer(repository, files, {changes: ['src/a.ts'], entries: [keptFix]}),
      ],
      {
        otherEntries: [
          {
            disposition: 'cannot_fix',
            finding_class: 'defect/review#3',
            reason: 'scope: needs a split',
          },
        ],
      }
    );

    // The run parks later, at the leftover park, with this fix committed.
    await expect(run).resolves.toMatchObject({isCommitted: true});
    expect(targets.map(({outcome}) => outcome)).toEqual([
      'fixed',
      'scope-exceeded',
      'scope-exceeded',
    ]);
    expect(commits(world)).toHaveLength(1);
    expect(effects.files.get('/audit/fix-2/dispositions.json')).not.toContain(
      'review#2'
    );
  });

  test('parks with no second round when HEAD moved during the first', async () => {
    const {run, specs} = roundOf([finding(), second()], () => [], {
      duringFirst: (world) => {
        world.head = 'head-2';
      },
    });

    await expect(run).rejects.toMatchObject({
      message: expect.stringMatching(/^a fix was abandoned \(/) as string,
      verdict: 'parked',
    });
    expect(specs).toHaveLength(1);
  });

  // The second finding's fix stays out of src/a.ts here, so the drop separates.
  test.each([
    {
      gate: [1, 1],
      name: 'before the gate',
      rounds: [
        {
          changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
          entries: [keptFix, chargedEntry('src/d.ts', 'src/c.ts')],
        },
        {
          changes: ['src/a.ts'],
          entries: [keptFix, chargedEntry('src/d.ts', 'src/c.ts')],
        },
      ],
    },
    {
      gate: [1, 0, 1],
      name: 'after a gate repair',
      rounds: [
        {
          changes: ['src/a.ts', 'src/d.ts'],
          entries: [keptFix, chargedEntry('src/d.ts')],
        },
        {
          changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
          entries: [keptFix, chargedEntry('src/d.ts', 'src/c.ts')],
        },
      ],
    },
  ])(
    'dropped $name, the round runs again when the kept fixes fail the gate',
    async ({gate, rounds}) => {
      const {effects, world} = treeWorld({gate: {unit: [...gate]}});

      effects.files.set('/tree/apps/web/package.json', '{}');
      const targets = [finding(), second()];
      const {call} = scriptedCalls([
        ...rounds.map((round) => fixer(world, effects, round)),
        fixer(world, effects, {changes: ['src/a.ts'], entries: [keptFix]}),
      ]);

      await expect(
        runFix(flowContext(effects, call), 'round-1', targets)
      ).resolves.toMatchObject({isCommitted: true});
      expect(targets.map(({outcome}) => outcome)).toEqual([
        'fixed',
        'scope-exceeded',
      ]);
      expect(commits(world)).toHaveLength(1);
      expect(effects.files.get('/audit/fix-2/dispositions.json')).not.toContain(
        'review#2'
      );
    }
  );

  // Once the second finding's fix is dropped alone, each stops the round past its gate.
  test.each([
    {
      name: 'the CHANGELOG scope check refuses it',
      reason: 'CHANGELOG.md',
      setUp: (world: World, isFirst: boolean) => {
        world.untracked = isFirst ? ['CHANGELOG.md'] : [];
      },
    },
    {
      name: 'its commit is refused',
      reason: 'commit refused',
      setUp: (world: World, isFirst: boolean) => {
        world.commitExit = isFirst ? 1 : 0;
      },
    },
  ])(
    'dropped alone, the round runs again when $name',
    async ({reason, setUp}) => {
      const {effects, world} = treeWorld();
      const targets = [finding(), second()];
      const keptEntry = {
        changed_paths: ['src/a.ts', 'CHANGELOG.md'],
        disposition: 'fixed',
      };
      const first = fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [keptEntry, chargedEntry('src/d.ts', 'src/c.ts')],
      });
      const again = fixer(world, effects, {
        changes: ['src/a.ts'],
        entries: [keptFix],
      });
      const {call} = scriptedCalls([
        (spec) => {
          setUp(world, true);

          return first(spec);
        },
        (spec) => {
          setUp(world, false);

          return again(spec);
        },
      ]);
      const context = flowContext(effects, call);

      await expect(runFix(context, 'round-1', targets)).resolves.toMatchObject({
        isCommitted: true,
      });
      expect(context.state.fixes[0]?.outcome).toContain(reason);
      expect(targets.map(({outcome}) => outcome)).toEqual([
        'fixed',
        'scope-exceeded',
      ]);
    }
  );

  test('dropped alone, the round runs again when the check right after the drop finds an edited sibling', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding({summary: namingE}), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/e.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {
            changed_paths: ['src/a.ts', 'src/e.ts'],
            disposition: 'fixed',
            siblings: ['src/e.ts'],
          },
          chargedEntry('src/d.ts', 'src/c.ts'),
        ],
      }),
      fixer(world, effects, {changes: ['src/a.ts'], entries: [keptFix]}),
    ]);
    const context = flowContext(effects, call);

    await expect(runFix(context, 'round-1', targets)).resolves.toMatchObject({
      isCommitted: true,
    });
    expect(context.state.fixes[0]?.outcome).toContain('edited a sibling');
    expect(targets.map(({outcome}) => outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
  });

  test('parks when the second round overruns too, with no third', async () => {
    const targets = [finding(), second(), third()];
    const {run, specs, world} = roundOf(targets, (repository, files) => [
      fixer(repository, files, {
        changes: ['src/a.ts', 'src/e.ts', 'src/c.ts'],
        entries: [
          keptFix,
          {
            changed_paths: ['src/a.ts', 'src/e.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#3',
          },
        ],
      }),
    ]);

    await expect(run).rejects.toBeInstanceOf(AuditStop);
    expect(targets.map(({outcome}) => outcome)).toEqual([
      'open',
      'scope-exceeded',
      'scope-exceeded',
    ]);
    expect(specs).toHaveLength(2);
    expect(commits(world)).toHaveLength(0);
  });
});

describe('the next attempt at an abandoned round', () => {
  const major = finding();
  const minor = finding({id: 'review#3', severity: 'Minor'});
  const overran = finding({id: 'review#2', outcome: 'scope-exceeded'});
  const failed = new FixAbandoned('why', 'why');
  const next = (
    targets: Finding[],
    {
      error = failed,
      isMinorsOnly = false,
      used = [],
    }: {
      error?: FixAbandoned;
      isMinorsOnly?: boolean;
      used?: RerunReason[];
    } = {}
  ) => nextRerun({isMinorsOnly}, error, {targets, used: new Set(used)});

  test('leaves out what overran, then everything below Major, each once', () => {
    const targets = [major, overran, minor];

    expect(next(targets)).toEqual({
      reason: 'over-budget',
      targets: [major, minor],
    });
    expect(next(targets, {used: ['over-budget']})).toEqual({
      reason: 'without-minors',
      targets: [major],
    });
    expect(
      next(targets, {used: ['over-budget', 'without-minors']})
    ).toBeUndefined();
  });

  test('is none for a round of one kind that overran nothing', () => {
    expect(next([major])).toBeUndefined();
    expect(next([minor])).toBeUndefined();
  });

  test('takes every other severity again after an undo that abandoned the round, once', () => {
    const otherMajor = finding({id: 'review#4'});
    const error = new FixAbandoned('why', 'why', {
      findingIds: [major.id],
      kind: 'undone-fix',
    });

    expect(next([major, otherMajor], {error})).toEqual({
      reason: 'without-undone',
      targets: [otherMajor],
    });
    expect(next([major, otherMajor, minor], {error})).toEqual({
      reason: 'without-undone',
      targets: [otherMajor, minor],
    });
    expect(
      next([major, otherMajor, minor], {error, used: ['without-undone']})
    ).toEqual({reason: 'without-minors', targets: [otherMajor]});
    // With no other Major left, the undone one is tried without the Minors.
    expect(next([major, minor], {error, used: ['without-undone']})).toEqual({
      reason: 'without-minors',
      targets: [major],
    });
    // Criticals and Majors alone: leaving the undone one out is still new.
    expect(
      next([major, otherMajor], {error, used: ['without-undone']})
    ).toEqual({reason: 'without-minors', targets: [otherMajor]});
    expect(next([major], {error})).toBeUndefined();
  });

  test('leaves what a repair already undid out of the rerun without the undone one', () => {
    const otherMajor = finding({id: 'review#4'});
    const error = new FixAbandoned('why', 'why', {
      findingIds: [otherMajor.id],
      kind: 'undone-fix',
    });
    const session = {isMinorsOnly: false, undoneIds: new Set([major.id])};

    expect(
      nextRerun(session, error, {
        targets: [major, otherMajor, minor],
        used: new Set(),
      })
    ).toEqual({reason: 'without-undone', targets: [minor]});
  });

  test.each([
    {kind: 'approved-wording' as const, lines: ['a line']},
    {kind: 'unoffered-machinery' as const, publicDetail: 'a path'},
  ])(
    'after a failure of kind $kind drops only the Minors, unless the fix is of Minors alone',
    (guard) => {
      const error = new FixAbandoned('why', 'why', guard);

      expect(next([major, minor], {error})).toEqual({
        reason: 'without-minors',
        targets: [major],
      });
      expect(next([major, overran], {error})).toBeUndefined();
      expect(next([minor, overran], {error, isMinorsOnly: true})).toEqual({
        reason: 'over-budget',
        targets: [minor],
      });
    }
  );
});
