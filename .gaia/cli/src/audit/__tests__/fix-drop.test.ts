import {describe, expect, test} from 'vitest';
import {hasBudget} from '../fix-attribution.js';
import {droppedNote, refuseRemadeDrops} from '../fix-drop.js';
import type {FixSession} from '../fix-session.js';
import {runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {AuditStop} from '../model.js';
import {namingE, second, third, treeWorld} from './fix-drop-world.js';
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
    ['outside the full loop has no budget', undefined, false],
    [
      'in the full loop has a budget',
      {isAuthored: () => true, isUnacceptedAuthored: () => true},
      true,
    ],
  ] as const)('an authored Minor %s', (_name, loop, expected) => {
    expect(
      hasBudget({loop}, finding({file: 'src/d.ts', severity: 'Minor'}))
    ).toBe(expected);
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
    // Its own fix was within budget: left open for a later run to retry.
    expect(targets.map((target) => target.outcome)).toEqual([
      'open',
      'scope-exceeded',
      'fixed',
    ]);
    expect(targets[0]?.notes.join(' ')).toContain(
      'dropped with a fix past its scope budget'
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
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts']}],
      }),
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
      fixer(world, effects, {
        changes: ['src/a.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts', 'src/c.ts']}],
      }),
    ]);

    await runFix(flowContext(effects, call), 'round-1', targets).catch(
      () => undefined
    );
    expect(commits(world)).toHaveLength(0);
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
    ]);
    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);

    expect(specs[1]?.prompt).toContain('fixes for review#2');
    expect(specs[1]?.prompt).toContain(
      'keep their entries in the result file unchanged'
    );
    expect(commits(world)).toHaveLength(0);
    // Refused as remade, before a budget check could charge the kept finding,
    // and parked named for the dropped finding's overrun.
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

  test('takes out an untracked file the dropped fix made and declared nowhere', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding(), second()];
    const overrun = fixer(world, effects, {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [
        {changed_paths: ['src/a.ts'], disposition: 'fixed'},
        {
          changed_paths: ['src/d.ts', 'src/c.ts'],
          disposition: 'fixed',
          finding_class: 'defect/review#2',
        },
      ],
    });
    const {call} = scriptedCalls([
      (spec) => {
        world.untracked.push('src/d-helper.ts');

        return overrun(spec);
      },
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(world.gone).toContain('src/d-helper.ts');
  });

  test('keeps a disputed entry that lists a path the drop puts back, so its dispute is settled', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/d.ts', 'src/c.ts'],
        entries: [
          {
            changed_paths: ['src/d.ts'],
            disposition: 'disputed',
            reason: 'not a defect',
          },
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
      // The dispute call: reached only when the drop keeps the finding.
      () => ({result: 'BRIEF-CONTRADICTS: "Q1: allow it"'}),
    ]);

    await runFix(flowContext(effects, call), 'round-1', targets);

    const notes = targets[0]?.notes.join(' ') ?? '';

    expect(notes).toContain('dispute: not a defect');
    expect(notes).not.toContain('left open to be retried');
    expect(targets[1]?.outcome).toBe('scope-exceeded');
  });

  test('separates a drop that puts back a path a kept dispute covers, and still settles the dispute', async () => {
    const {effects, world} = treeWorld();
    const disputed = finding({file: 'src/d.ts', id: 'review#3'});
    const targets = [finding(), second(), disputed];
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
          {
            changed_paths: ['src/d.ts'],
            disposition: 'disputed',
            finding_class: 'defect/review#3',
            reason: 'not a defect',
          },
        ],
      }),
      () => ({result: 'BRIEF-CONTRADICTS: "Q1: allow it"'}),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets.map((target) => target.outcome)).toEqual([
      'fixed',
      'scope-exceeded',
      expect.not.stringMatching(/^fixed$/),
    ]);
    expect(disputed.notes.join(' ')).toContain('dispute: not a defect');
  });

  test('separates a drop that puts back a path no entry lists, though a kept dispute covers it', async () => {
    const {effects, world} = treeWorld();
    const disputed = finding({file: 'src/d.ts', id: 'review#3'});
    const targets = [finding(), second(), disputed];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        declared: ['src/a.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
          {
            changed_paths: [],
            disposition: 'disputed',
            finding_class: 'defect/review#3',
            reason: 'not a defect',
          },
        ],
      }),
      () => ({result: 'BRIEF-CONTRADICTS: "Q1: allow it"'}),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(targets[1]?.outcome).toBe('scope-exceeded');
    expect(disputed.notes.join(' ')).toContain('dispute: not a defect');
  });

  test('abandons the round when a path no entry lists sits only in the budget of a kept dispute', async () => {
    const {effects, world} = treeWorld();
    const disputed = finding({file: 'src/e.ts', id: 'review#3'});
    const targets = [finding(), second(), disputed];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/d.ts', 'src/c.ts', 'src/e.ts'],
        declared: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
          {
            changed_paths: [],
            disposition: 'disputed',
            finding_class: 'defect/review#3',
            reason: 'not a defect',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });

  test('abandons the round when a gate repair remakes a stray file the drop took out', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1]}});
    const targets = [finding(), second()];
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const dropped = {
      changed_paths: ['src/d.ts', 'src/c.ts'],
      disposition: 'fixed',
      finding_class: 'defect/review#2',
    };
    const overrun = fixer(world, effects, {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [kept, dropped],
    });
    const repair = fixer(world, effects, {
      changes: ['src/a.ts'],
      declared: ['src/a.ts', 'src/d-helper.ts'],
      entries: [kept, dropped],
    });
    // Set once the context exists: the remade file is read from its root.
    let root = '';
    const {call} = scriptedCalls([
      (spec) => {
        world.untracked.push('src/d-helper.ts');

        return overrun(spec);
      },
      (spec) => {
        world.untracked.push('src/d-helper.ts');
        effects.files.set(`${root}/src/d-helper.ts`, 'remade');

        return repair(spec);
      },
    ]);
    const context = flowContext(effects, call);

    root = context.root;

    await expect(runFix(context, 'round-1', targets)).rejects.toBeInstanceOf(
      AuditStop
    );
    expect(world.gone).toContain('src/d-helper.ts');
    expect(commits(world)).toHaveLength(0);
  });

  test('commits the kept fix when a gate step makes again a stray file no result declares', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1]}});
    const targets = [finding(), second()];
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const dropped = {
      changed_paths: ['src/d.ts', 'src/c.ts'],
      disposition: 'fixed',
      finding_class: 'defect/review#2',
    };
    const overrun = fixer(world, effects, {
      changes: ['src/a.ts', 'src/d.ts', 'src/c.ts'],
      entries: [kept, dropped],
    });
    const repair = fixer(world, effects, {
      changes: ['src/a.ts'],
      entries: [kept, dropped],
    });
    const {call} = scriptedCalls([
      (spec) => {
        world.untracked.push('src/d-helper.ts');

        return overrun(spec);
      },
      (spec) => {
        world.untracked.push('src/d-helper.ts');

        return repair(spec);
      },
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).resolves.toMatchObject({isCommitted: true});
    expect(commits(world)).toHaveLength(1);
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
