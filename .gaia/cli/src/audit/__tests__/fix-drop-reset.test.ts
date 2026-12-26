import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runFix} from '../fix.js';
import {
  namingE,
  RAN_AGAIN,
  second,
  stopsAtRerun,
  treeWorld,
} from './fix-drop-world.js';
import {
  commits,
  finding,
  fixer,
  flowContext,
  scriptedCalls,
  writer,
} from './fix-world.js';

const overrunBeside = (
  overrides: {
    behaviors?: {behavior: string; kind: string}[];
    isSecurity?: boolean;
    otherPaths?: string[];
    /** Paths the dropped entry lists beside its own. */
    sharedPaths?: string[];
  } = {}
) => {
  const {effects, world} = treeWorld();
  const targets = [
    finding({isSecurity: overrides.isSecurity ?? false}),
    second(),
  ];
  const {call} = scriptedCalls([
    fixer(world, effects, {
      behaviors: overrides.behaviors,
      changes: [
        'src/a.ts',
        'src/d.ts',
        'src/c.ts',
        ...(overrides.sharedPaths ?? []),
      ],
      entries: [
        {
          changed_paths: overrides.otherPaths ?? ['src/a.ts'],
          disposition: 'fixed',
        },
        {
          changed_paths: [
            'src/d.ts',
            'src/c.ts',
            ...(overrides.sharedPaths ?? []),
          ],
          disposition: 'fixed',
          finding_class: 'defect/review#2',
        },
      ],
    }),
    stopsAtRerun,
  ]);

  return {
    run: runFix(flowContext(effects, call), 'round-1', targets),
    targets,
    world,
  };
};

describe('a fix no finding’s drop can isolate resets the whole round', () => {
  test.each([
    ['a security target', {isSecurity: true}, RAN_AGAIN],
    [
      'declared security behaviors',
      {behaviors: [{behavior: 'only owners read', kind: 'access'}]},
      RAN_AGAIN,
    ],
    [
      'every target dropped, and nothing left to run again for',
      {otherPaths: ['src/a.ts', 'src/c.ts']},
      'a fix went past its scope budget',
    ],
  ])('with %s', async (_kind, overrides, ending) => {
    const {run, world} = overrunBeside(overrides);

    await expect(run).rejects.toThrow(ending);
    expect(commits(world)).toHaveLength(0);
  });

  test('but one marked security only by its words is dropped or kept like any other', async () => {
    const {effects, world} = treeWorld();
    const worded = finding({isFlaggedSecurity: false, isSecurity: true});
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
    const targets = [worded, second()];

    context.state.findings = [
      finding({file: 'src/flagged.ts', id: 'review#9', isSecurity: true}),
      ...targets,
    ];
    await runFix(context, 'round-1', targets);

    expect(commits(world)).toHaveLength(1);
    expect(targets.map(({outcome}) => outcome)).toEqual([
      'fixed',
      'scope-exceeded',
    ]);
  });

  test('with a shared path a dropped entry also lists', async () => {
    const {run, world} = overrunBeside({
      otherPaths: ['src/a.ts', 'CHANGELOG.md'],
      sharedPaths: ['CHANGELOG.md'],
    });

    await expect(run).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
  });

  test('with a path no entry lists that a kept and a dropped budget both cover', async () => {
    const {effects, world} = treeWorld();
    const targets = [
      finding({summary: namingE}),
      finding({file: 'src/d.ts', id: 'review#2', summary: namingE}),
    ];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/d.ts', 'src/a.ts', 'src/c.ts', 'src/e.ts'],
        entries: [
          {changed_paths: ['src/a.ts', 'src/c.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
      stopsAtRerun,
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
  });

  test('with a path no entry lists that only a kept budget covers', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding({summary: namingE}), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        // The fake stages only the first path it is given.
        changes: ['src/d.ts', 'src/a.ts', 'src/c.ts', 'src/e.ts'],
        declared: ['src/d.ts', 'src/a.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
      stopsAtRerun,
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
  });

  test('with an untracked file no entry declares that a kept budget covers', async () => {
    const {effects, world} = treeWorld();
    const targets = [finding({summary: namingE}), second()];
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
        world.untracked.push('src/e.ts');

        return overrun(spec);
      },
      stopsAtRerun,
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
  });

  test("with a reverted path a kept finding's budget reaches", async () => {
    const {effects, world} = treeWorld();
    const targets = [
      finding({summary: 'a defect reaching src/d.ts'}),
      second(),
    ];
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
      stopsAtRerun,
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
  });

  test('named for the overrun when a kept fix leans on the dropped budget', async () => {
    const {effects, world} = treeWorld();
    const targets = [
      finding(),
      finding({file: 'src/d.ts', id: 'review#2', summary: namingE}),
    ];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/e.ts', 'src/d.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts', 'src/e.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/c.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
      stopsAtRerun,
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
    expect(targets.map((target) => target.outcome)).toEqual([
      'open',
      'scope-exceeded',
    ]);
  });

  test("with a manifest answer left for the dropped fix's new file", async () => {
    const {effects, world} = treeWorld();
    const manifest = '.gaia/manifest.json';
    const targets = [finding(), second()];

    effects.files.set(
      `/tree/${manifest}`,
      JSON.stringify({files: {'src/new.ts': {ship: true}}})
    );
    effects.files.set('/tree/src/new.ts', 'export const added = 1;\n');
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', manifest, 'src/d.ts', 'src/new.ts'],
        entries: [
          {changed_paths: ['src/a.ts', manifest], disposition: 'fixed'},
          {
            changed_paths: ['src/d.ts', 'src/new.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
      stopsAtRerun,
    ]);

    await expect(
      runFix(
        flowContext(effects, call, {isMaintainerRepo: true}),
        'round-1',
        targets
      )
    ).rejects.toThrow(RAN_AGAIN);
    expect(commits(world)).toHaveLength(0);
    expect(targets.map((target) => target.outcome)).toEqual([
      'open',
      'scope-exceeded',
    ]);
  });

  test('with security behaviors a gate repair left out of the result', async () => {
    const {effects, world} = treeWorld({gate: {unit: [1]}});

    effects.files.set('/tree/apps/web/package.json', '{}');
    const kept = {changed_paths: ['src/a.ts'], disposition: 'fixed'};
    const charged = {disposition: 'fixed', finding_class: 'defect/review#2'};
    const targets = [finding(), second()];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
        changes: ['src/a.ts', 'src/d.ts'],
        entries: [kept, {...charged, changed_paths: ['src/d.ts']}],
      }),
      writer(world, effects, {reason: 'no seam', status: 'not-testable'}),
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
  });

  test('with a path no entry lists beside an unbudgeted target', async () => {
    const {effects, world} = treeWorld();
    const targets = [
      finding(),
      finding({file: 'unit', id: 'ci#1', source: 'ci'}),
    ];
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts', 'src/c.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: [],
            disposition: 'fixed',
            finding_class: 'defect/ci#1',
          },
        ],
      }),
    ]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', targets)
    ).rejects.toBeInstanceOf(AuditStop);
    expect(commits(world)).toHaveLength(0);
  });
});
