import {describe, expect, test} from 'vitest';
import {fixerLabel} from '../fix-fixer.js';
import {runFix} from '../fix.js';
import {PROSE_SOURCE} from '../state.js';
import {fail, ok} from './fake-effects.js';
import {
  AUDIT,
  commits,
  finding,
  fixer,
  flowContext,
  MACHINERY,
  newWorld,
  ranGateSteps,
  SCRATCH,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

describe('runFix', () => {
  test("a code fix hands the fixer the branch's neighbours list", async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const unwrapped = {...effects};

    effects.files.set(`${MACHINERY}/.gaia/scripts/prose-neighbours.mjs`, '');
    effects.runAsync = async (command, args, options) =>
      command === 'node' ?
        ok('{"neighbours": [], "truncated": false}')
      : unwrapped.runAsync(command, args, options);
    const {call, specs} = scriptedCalls([fixer(world, effects)]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(specs[0]?.prompt).toContain(`${AUDIT}/fix-1-neighbours.json`);
  });

  test.each([
    [
      'leaves out a neighbour no specialist audit was offered for',
      ok(
        '{"neighbours": [{"file": ".gaia/audit/path-classes.json"}, {"file": "wiki/page.md"}], "truncated": false}'
      ),
      `${AUDIT}/fix-1-neighbours.json`,
      '{"neighbours":[{"file":"wiki/page.md"}],"truncated":false}\n',
    ],
    [
      'records its own event when the lister fails',
      fail('lister crashed'),
      `${AUDIT}/events.jsonl`,
      '"kind":"fixer-neighbours-failed"',
    ],
  ])("a code fix's listing %s", async (_name, listed, file, written) => {
    const world = newWorld();
    const effects = worldEffects(world);
    const unwrapped = {...effects};

    effects.runAsync = async (command, args, options) =>
      command === 'node' ? listed : unwrapped.runAsync(command, args, options);
    const {call} = scriptedCalls([fixer(world, effects)]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(effects.files.get(file)).toContain(written);
  });

  test('the threads are brought up to date before the fixer starts and after the push', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([fixer(world, effects)]);
    const target = finding();
    const seen: unknown[] = [];

    await runFix(
      flowContext(effects, call, {
        syncThreads: async () => {
          seen.push([target.outcome, specs.length, commits(world).length]);
        },
      }),
      'round-1',
      [target]
    );

    expect(seen).toEqual([
      ['open', 0, 0],
      ['fixed', 1, 1],
    ]);
  });

  test('a repair by an earlier fix of the round keeps that fix’s commit', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        changes: ['src/a.ts'],
        entries: [
          {changed_paths: ['src/a.ts'], disposition: 'fixed'},
          {
            changed_paths: ['src/e.ts'],
            disposition: 'fixed',
            finding_class: 'defect/review#2',
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);
    const own = finding();
    const earlier = finding({id: 'review#2'});

    context.state.fixes.push({
      after: 'head-1',
      before: 'head-0',
      isCommitted: true,
      label: 'review',
      outcome: 'committed',
      round: 1,
    });
    await runFix(context, 'review-minors', [own, earlier], {
      earlierPathsOf: () => ['src/e.ts'],
    });

    expect([own.fixCommit, earlier.fixCommit]).toEqual(['head-2', 'head-1']);
  });

  test('a fixed finding is committed through the hooks and pushed', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call);
    const target = finding({direction: 'use the guard'});
    const outcome = await runFix(context, 'round-1', [target]);

    expect(outcome).toEqual({
      after: 'head-2',
      before: 'head-1',
      heldOut: [],
      isCommitted: true,
    });
    expect(target.outcome).toBe('fixed');
    // The commit its review thread names.
    expect(target.fixCommit).toBe('head-2');
    expect(specs[0]).toMatchObject({
      kind: 'fixer',
      model: 'sonnet',
      shape: 'agentWrite',
      tools: 'Read,Edit,Write,Bash,Grep,Glob',
    });
    expect(specs[0]?.prompt).toContain(`Read ${AUDIT}/brief.md in full`);
    expect(specs[0]?.prompt).toContain(
      `scratch copy you make (a mutation proof, a check run outside the checkout) under ${SCRATCH},`
    );
    expect(specs[0]?.prompt).not.toContain('protected_path');
    expect(commits(world)[0]).toContain('fix(audit): address round 1 findings');
    expect(commits(world)[0]).not.toContain('--no-verify');
    // The pre-audit CI is waited out before the first push cancels it.
    expect(context.state.isPreAuditCiSettled).toBe(true);
    expect(world.runs).toContainEqual([
      'git',
      '-C',
      '/tree',
      'push',
      'origin',
      'HEAD',
    ]);
    expect(ranGateSteps(world)).toEqual([
      'lint',
      'value-sets',
      'typecheck',
      'knip',
      'unit',
    ]);
    expect(
      JSON.parse(effects.files.get(`${AUDIT}/fix-1/dispositions.json`) ?? '')
        .entries[0]
    ).toMatchObject({
      direction: 'use the guard',
      finding_class: 'defect/review#1',
      path: 'src/a.ts',
      severity: 'Major',
    });
    expect(context.state.fixes).toEqual([
      {
        after: 'head-2',
        before: 'head-1',
        isCommitted: true,
        label: 'round-1',
        outcome: 'committed',
        round: 1,
      },
    ]);
  });

  test('a finding on the PR body is recorded and no fixer runs', async () => {
    const world = newWorld();
    const {call, specs} = scriptedCalls([]);
    const context = flowContext(worldEffects(world), call);
    const target = finding({file: 'PR body'});
    const outcome = await runFix(context, 'round-1', [target]);

    expect(target.outcome).toBe('recorded');
    expect(outcome.isCommitted).toBe(false);
    expect(specs).toHaveLength(0);
    expect(context.state.fixes).toHaveLength(0);
  });

  test('a finding on an enforcement path costs no fixer call: a Minor is recorded, a Major stays open', async () => {
    const world = newWorld({enforcementPaths: ['.gaia/scripts/x-lib.sh']});
    const {call, specs} = scriptedCalls([]);
    const context = flowContext(worldEffects(world), call);
    const minor = finding({
      file: '.gaia/scripts/x-lib.sh',
      severity: 'Minor',
      source: PROSE_SOURCE,
    });
    const major = finding({file: '.gaia/scripts/x-lib.sh', id: 'review#2'});
    const outcome = await runFix(context, 'round-1', [minor, major]);

    expect(specs).toHaveLength(0);
    expect(outcome.isCommitted).toBe(false);
    expect(context.state.fixes).toHaveLength(0);
    expect(minor.outcome).toBe('recorded');
    expect(major.outcome).toBe('open');
    expect(major.notes[0]).toMatch(/^cannot_fix: .*enforcement list/);
  });

  test('beside an enforcement-path finding, the other finding is fixed and the prompt lists the enforcement paths', async () => {
    const world = newWorld({
      enforcementPaths: ['.gaia/scripts/x-lib.sh', '.claude/hooks/y.sh'],
    });
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call);
    const routed = finding({file: '.gaia/scripts/x-lib.sh', id: 'review#2'});
    const target = finding();

    await runFix(context, 'round-1', [routed, target]);

    expect(target.outcome).toBe('fixed');
    expect(routed.outcome).toBe('open');
    expect(
      JSON.parse(
        effects.files.get(`${AUDIT}/fix-1/dispositions.json`) ?? ''
      ).entries.map(({path}: {path: string}) => path)
    ).toEqual(['src/a.ts']);
    expect(specs[0]?.prompt).toContain(
      'returns cannot_fix): .gaia/scripts/x-lib.sh, .claude/hooks/y.sh'
    );
    expect(specs[0]?.prompt).toContain('How to repair a false');
  });

  test('a finding on a file outside the repository costs no fixer call and stays out of the dispositions', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call);
    const outside = finding({file: '/elsewhere/CLAUDE.md', id: 'review#2'});
    const target = finding();

    await runFix(context, 'round-1', [outside, target]);

    expect(target.outcome).toBe('fixed');
    expect(outside.outcome).toBe('open');
    expect(
      JSON.parse(
        effects.files.get(`${AUDIT}/fix-1/dispositions.json`) ?? ''
      ).entries.map(({path}: {path: string}) => path)
    ).toEqual(['src/a.ts']);
    expect(specs).toHaveLength(1);
  });

  test('an unread enforcement list sends the fixer to where it is defined', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([fixer(world, effects)]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(specs[0]?.prompt).toContain(
      'returns cannot_fix): every path in the ENFORCEMENT_PATHS array in .gaia/scripts/audit-fix-verify-state-lib.sh'
    );
    // The merge base's copy, which the audited tree cannot shorten.
    expect(specs[0]?.prompt).toContain(
      `read the copy at ${MACHINERY}/.gaia/scripts/audit-fix-verify-state-lib.sh`
    );
    // The copy that failed to load may be unreadable for the fixer too.
    expect(specs[0]?.prompt).toContain(
      'if you cannot read that copy, edit nothing under .claude/, .gaia/ or apps/web/.claude/'
    );
  });

  test('unattended, a finding on a protected path costs no fixer call and a Critical is marked protected', async () => {
    const world = newWorld({protectedPaths: ['.claude/hooks/z.sh']});
    const {call, specs} = scriptedCalls([]);
    const context = flowContext(worldEffects(world), call, {
      isUnattendedAutonomy: true,
    });
    const critical = finding({
      file: '.claude/hooks/z.sh',
      severity: 'Critical',
    });

    await runFix(context, 'round-1', [critical]);

    expect(specs).toHaveLength(0);
    expect(critical.outcome).toBe('protected');
  });

  test('unattended, a protected path on the enforcement list too is marked protected', async () => {
    const world = newWorld({
      enforcementPaths: ['.claude/hooks/z.sh'],
      protectedPaths: ['.claude/hooks/z.sh'],
    });
    const {call} = scriptedCalls([]);
    const context = flowContext(worldEffects(world), call, {
      isUnattendedAutonomy: true,
    });
    const critical = finding({
      file: '.claude/hooks/z.sh',
      severity: 'Critical',
    });

    await runFix(context, 'round-1', [critical]);

    expect(critical.outcome).toBe('protected');
  });

  test.each([
    {
      note: /^protected path: \.claude\/hooks\/z\.sh/,
      outcome: 'protected',
      severity: 'Critical',
    },
    {
      note: /^protected path: \.claude\/hooks\/z\.sh/,
      outcome: 'open',
      severity: 'Major',
    },
    // One not on the pull request's own lines is recorded before any routing.
    {note: /^a Minor: recorded/, outcome: 'recorded', severity: 'Minor'},
  ] as const)(
    'unattended, a $severity on a protected path also on the enforcement list is settled with no fixer call',
    async ({note, outcome, severity}) => {
      const world = newWorld({
        enforcementPaths: ['.claude/hooks/z.sh'],
        protectedPaths: ['.claude/hooks/z.sh'],
      });
      const {call, specs} = scriptedCalls([]);
      const context = flowContext(worldEffects(world), call, {
        isUnattendedAutonomy: true,
      });
      const target = finding({file: '.claude/hooks/z.sh', severity});

      const result = await runFix(context, 'round-1', [target]);

      expect(specs).toHaveLength(0);
      expect(result.isCommitted).toBe(false);
      expect(target.outcome).toBe(outcome);
      expect(target.notes[0]).toMatch(note);
    }
  );

  test('attended, a protected path still goes to the fixer', async () => {
    const world = newWorld({protectedPaths: ['src/a.ts']});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(specs).toHaveLength(1);
  });
});

test.each([
  [1, 1, 'Fix'],
  [1, 2, 'Fix (second pass)'],
  [1, 3, 'Fix (pass 3)'],
  [2, 1, 'Fix, round 2'],
  [2, 2, 'Fix, round 2 (second pass)'],
])('fixer round %i attempt %i is labelled %s', (round, attempt, label) => {
  expect(fixerLabel(round, attempt)).toBe(label);
});
