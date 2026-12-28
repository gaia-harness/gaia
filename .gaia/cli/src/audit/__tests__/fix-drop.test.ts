import {describe, expect, test} from 'vitest';
import {hasBudget} from '../fix-attribution.js';
import {droppedNote, refuseRemadeDrops} from '../fix-drop.js';
import type {FixSession} from '../fix-session.js';
import {runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {emptyAuditState} from '../state.js';
import {
  namingE,
  RAN_AGAIN,
  second,
  stopsAtRerun,
  third,
  treeWorld,
} from './fix-drop-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  newWorld,
  ranGateSteps,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

describe('a fix past one finding’s budget', () => {
  test("drops that finding's fix alone and commits the other", async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);
    const outcome = await runFix(
      flowContext(effects, call),
      'round-1',
      targets
    );

    expect(outcome).toMatchObject({isCommitted: true});
    expect(outcome.abandoned).toBeUndefined();
    expect(commits(world)).toHaveLength(1);
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(
      restored.toSorted((left, right) => left.localeCompare(right))
    ).toEqual(['src/c.ts', 'src/d.ts']);
    expect(targets[1]?.notes.join(' ')).not.toContain('src/c.ts');
  });

  test("in the full loop, an authored Minor's fix past its budget is dropped and deferred", async () => {
    const {effects, world} = treeWorld();
    const minor = finding({
      file: 'src/d.ts',
      id: 'review#2',
      severity: 'Minor',
    });
    const targets = [finding(), minor];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    context.loop = {isAuthored: () => true, isUnacceptedAuthored: () => true};
    context.state.findings.push(...targets);
    await runFix(context, 'round-1', targets);

    expect(minor.outcome).toBe('scope-exceeded');

    settleLeftovers(context);

    expect(minor).toMatchObject({
      deferral: {by: 'driver', criterion: 3},
      outcome: 'deferred',
    });
  });

  test.each([
    ['not authored', false],
    ['authored', true],
  ] as const)('a Minor that is %s has a budget: %s', (_name, isAuthored) => {
    expect(
      hasBudget(
        {isUnacceptedAuthored: () => isAuthored, state: emptyAuditState()},
        finding({file: 'src/d.ts', severity: 'Minor'})
      )
    ).toBe(isAuthored);
  });

  test("a Minor the audit's own fix broke has a budget, authored or not", () => {
    expect(
      hasBudget(
        {isUnacceptedAuthored: () => false, state: emptyAuditState()},
        finding({
          admittedAs: 'fix-break',
          file: 'src/d.ts',
          severity: 'Minor',
        })
      )
    ).toBe(true);
  });

  test('drops a finding the fixer returned as wider than its budget, and commits the other', async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            disposition: 'cannot_fix',
            finding_class: 'defect/review#2',
            reason: 'scope: needs a split',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(restored).toEqual([]);
  });

  test("keeps a wider-than-budget finding's reason when git cannot list the change", async () => {
    const {effects, world} = treeWorld({headDiffExit: 128});
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            disposition: 'cannot_fix',
            finding_class: 'defect/review#2',
            reason: 'scope: needs a split',
          },
        ],
      }),
    ]);

    await runFix(flowContext(effects, call), 'round-1', targets).catch(
      () => undefined
    );
    expect(targets[1]?.notes).toContain('cannot_fix: scope: needs a split');
  });

  test('drops a finding whose entry lists a path the drop puts back', async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding(), second(), third()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/e.ts', 'src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {
            changed_paths: ['src/a.ts', 'src/d.ts'],
            disposition: 'fixed',
            stale_references: ['docs/a.md'],
          },
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
          {
            changed_paths: ['src/e.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#3',
          },
        ],
      }),
    ]);

    const context = flowContext(effects, call);

    await expect(runFix(context, 'round-1', targets)).resolves.toMatchObject({
      isCommitted: true,
    });
    // Its own fix was within budget: left open, and its note promises no retry.
    expect(targets.map((target) => target.outcome)).toEqual([
      'open',
      'scope-exceeded',
      'fixed',
    ]);
    expect(targets[0]?.notes.join(' ')).toMatch(
      /dropped with a fix past its scope budget.* that fix changed$/
    );
    expect(
      context.state.findings.some((entry) => entry.file === 'docs/a.md')
    ).toBe(false);
    expect(
      restored.toSorted((left, right) => left.localeCompare(right))
    ).toEqual(['src/a.ts', 'src/c.ts', 'src/d.ts']);
  });

  test('gates the kept fixes again when a gate repair goes past a budget', async () => {
    const {effects, restored, world} = treeWorld({gate: {unit: [1]}});

    effects.files.set('/tree/apps/web/package.json', '{}');
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const charged = {disposition: 'fixed', finding_class: 'defect/review#2'};
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts']}],
      }),
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
    expect(ranGateSteps(world).filter((step) => step === 'unit')).toHaveLength(
      3
    );
    expect(
      restored.toSorted((left, right) => left.localeCompare(right))
    ).toEqual(['src/c.ts', 'src/d.ts']);
  });

  test('spends no second repair on a step the first gate repaired', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1, 0, 1]}});

    effects.files.set('/tree/apps/web/package.json', '{}');
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const charged = {disposition: 'fixed', finding_class: 'defect/review#2'};
    const targets = [finding(), second()];
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts']}],
      }),
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
      stopsAtRerun,
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
    // The call after the one repair opens the second round.
    expect(specs.map(({step}) => step)).toEqual([
      'fixer-1-1',
      'fixer-1-2',
      'fixer-2-1',
    ]);
  });

  describe('a dropped fix in a file the pull request changed', () => {
    // src/a.ts is the pull request's own file, so every kept budget reaches it.
    const droppedEntry = {
      changed_paths: ['src/a.ts', 'src/c.ts'],
      disposition: 'fixed',
    };
    const keptEntry = {
      changed_paths: ['src/d.ts'],
      disposition: 'fixed',
      finding_class: 'defect/review#2',
    };

    const roundOf = (
      entries: NonNullable<Parameters<typeof fixer>[2]>['entries'],
      targets: ReturnType<typeof finding>[]
    ) => {
      const {effects, restored, world} = treeWorld({
        pullRequestChanged: ['src/a.ts'],
      });
      const {call} = scriptedCalls([
        fixer(world, effects, {
          changes: ['src/d.ts', 'src/a.ts', 'src/c.ts'],
          entries,
        }),
        stopsAtRerun,
      ]);

      return {
        restored,
        run: runFix(flowContext(effects, call), 'round-1', targets),
        targets,
        world,
      };
    };

    test('goes alone, and the kept fix commits', async () => {
      const {restored, run, targets, world} = roundOf(
        [droppedEntry, keptEntry],
        [finding(), second()]
      );

      await expect(run).resolves.toMatchObject({isCommitted: true});
      expect(targets.map((target) => target.outcome)).toEqual([
        'scope-exceeded',
        'fixed',
      ]);
      expect(commits(world)).toHaveLength(1);
      expect(
        restored.toSorted((left, right) => left.localeCompare(right))
      ).toEqual(['src/a.ts', 'src/c.ts']);
    });

    test.each([
      {
        entries: [
          droppedEntry,
          keptEntry,
          {
            changed_paths: ['src/a.ts'],
            disposition: 'disputed',
            finding_class: 'defect/review#3',
            reason: 'by design',
          },
        ],
        name: 'a kept entry lists that file too',
        targets: [finding(), second(), third()],
      },
      {
        entries: [droppedEntry, keptEntry],
        name: 'a kept fix has no entry',
        targets: [finding(), second(), third()],
      },
      {
        entries: [
          droppedEntry,
          keptEntry,
          {disposition: 'fixed', finding_class: 'defect/review#3'},
        ],
        name: 'a kept finding names no file',
        targets: [finding(), second(), finding({file: '', id: 'review#3'})],
      },
      {
        entries: [droppedEntry, keptEntry],
        name: 'a kept finding names that file',
        targets: [
          finding(),
          finding({
            file: 'src/d.ts',
            id: 'review#2',
            summary: 'a defect reaching src/a.ts',
          }),
        ],
      },
    ])('abandons the round when $name', async ({entries, targets}) => {
      const {run, world} = roundOf(entries, targets);

      await expect(run).rejects.toThrow(RAN_AGAIN);
      expect(commits(world)).toHaveLength(0);
    });
  });

  test("puts back a dropped finding's edit to a path it never declared", async () => {
    const {effects, restored, world} = treeWorld();
    const targets = [finding({summary: namingE}), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/d.ts', 'src/a.ts', 'src/c.ts', 'src/e.ts'],
        declared: ['src/d.ts', 'src/a.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts', 'src/c.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'scope-exceeded',
      'fixed',
    ]);
    expect(restored).toContain('src/e.ts');
  });

  test('abandons the round when a gate repair remakes a dropped fix', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1]}});
    const targets = [finding(), second()];
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const dropped = {disposition: 'fixed', finding_class: 'defect/review#2'};
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, {...dropped, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts'],
        entries: [kept, {...dropped, changed_paths: ['src/d.ts']}],
      }),
      stopsAtRerun,
    ]);
    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);

    expect(specs[1]?.prompt).toContain('fixes for review#2');
    expect(specs[1]?.prompt).toContain(
      'keep their entries in the result file unchanged'
    );
    expect(commits(world)).toHaveLength(0);
    // Refused as remade, before a budget check could charge the kept finding,
    // so only the dropped one stays out of the second round.
    expect(targets[0]?.outcome).toBe('open');
    expect(targets[1]?.outcome).toBe('scope-exceeded');
  });

  test('tells a verifier continuation after a drop to keep the dropped entries', async () => {
    const {effects, world} = treeWorld({
      gate: {unit: [1]},
      verdicts: [[], ['missing-disposition: review#2'], []],
    });
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const dropped = {
      changed_paths: ['src/d.ts', 'src/c.ts'],
      disposition: 'fixed',
      finding_class: 'defect/review#2',
    };
    const repair = {changes: ['src/a.ts'], entries: [kept, dropped]};
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, dropped],
      }),
      fixer(world, effects, repair),
      fixer(world, effects, repair),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [finding(), second()])
    ).resolves.toMatchObject({isCommitted: true});
    expect(specs[2]?.prompt).toContain(
      'keep their entries in the result file unchanged'
    );
  });

  test('says git could not list, not remade, when the listing fails', () => {
    const world = newWorld({headDiffExit: 128});
    const context = flowContext(worldEffects(world), scriptedCalls([]).call);
    const session = {
      context,
      dropped: {findings: [], paths: ['src/c.ts'], stray: []},
    } as unknown as FixSession;

    expect(() => refuseRemadeDrops(session)).toThrow(
      'git could not list what the fix changed'
    );
  });

  test('claims no revert for a dropped finding that changed nothing', () => {
    const session = {
      dropped: {findings: [second()], paths: [], stray: []},
    } as unknown as FixSession;

    expect(droppedNote(session)).not.toContain('were reverted');
    expect(droppedNote(session)).toContain('review#2 were dropped');
  });

  test("records no stale line for a dropped finding's reverted fix", async () => {
    const {effects, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
            stale_references: ['docs/d.md'],
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', targets);

    expect(targets[1]?.outcome).toBe('scope-exceeded');
    expect(
      context.state.findings.some((entry) => entry.file === 'docs/d.md')
    ).toBe(false);
  });
});
