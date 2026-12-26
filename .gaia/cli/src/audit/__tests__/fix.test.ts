import {beforeEach, describe, expect, test, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {settleDispute} from '../challenge.js';
import {FINDINGS_END, FINDINGS_START, renderComment} from '../comment.js';
import {excludeUntracked, releaseExcluded} from '../fix-exclude.js';
import {fixerLabel} from '../fix-fixer.js';
import {repairFinalGate, runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {AuditStop} from '../model.js';
import type {FlowContext} from '../state.js';
import {PROSE_SOURCE} from '../state.js';
import {fail, ok} from './fake-effects.js';
import type {World} from './fix-world.js';
import {
  AUDIT,
  commits,
  finding,
  fixer,
  flowContext,
  idle,
  MACHINERY,
  newWorld,
  ranGateSteps,
  SCRATCH,
  scriptedCalls,
  sessionless,
  worldEffects,
  writer,
} from './fix-world.js';

vi.mock(import('../challenge.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  settleDispute: vi.fn(async () => {}),
}));

beforeEach(() => {
  vi.mocked(settleDispute).mockClear();
});

const resets = (effectsRuns: {args: readonly string[]}[]): number =>
  effectsRuns.filter((call) => call.args.includes('--hard')).length;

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

  test('an idle fixer gets one continuation in its own session', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([idle, fixer(world, effects)]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(outcome.isCommitted).toBe(true);
    expect(specs[1]?.resume).toBe('fixer-session');
    expect(specs[1]?.prompt).toContain('You changed no file');
  });

  test.each([
    {changed: [], tree: 'untouched'},
    {changed: ['src/a.ts'], tree: 'partly edited'},
  ])(
    'a first call that started no session gets the fixer prompt again, tree $tree, and keeps the verifier retry',
    async ({changed}) => {
      const world = newWorld({verdicts: [['undeclared-path: x'], []]});
      const effects = worldEffects(world);

      const failed = sessionless(
        () => {
          world.changed.push(...changed);

          return undefined;
        },
        {isOk: false}
      );
      const {call, specs} = scriptedCalls([
        failed,
        fixer(world, effects),
        fixer(world, effects),
      ]);
      const outcome = await runFix(flowContext(effects, call), 'round-1', [
        finding(),
      ]);

      expect(specs[1]?.resume).toBeUndefined();
      expect(specs[1]?.prompt).toContain(specs[0]?.prompt);
      expect(specs[1]?.prompt).toContain('No earlier call returned a session');
      expect(specs[1]?.label).toBe('Fix (second pass, restart)');
      expect(specs[1]?.prompt).not.toContain('You changed no file');
      expect(specs[1]?.prompt).not.toContain('The verifier refused');
      expect(specs[2]?.resume).toBe('fixer-session');
      expect(specs[2]?.prompt).toContain('undeclared-path: x');
      expect(outcome.isCommitted).toBe(true);
    }
  );

  test('a successful call with no session is not restarted, and its later continuation carries the fixer prompt', async () => {
    const world = newWorld({verdicts: [['undeclared-path: x'], []]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      sessionless(fixer(world, effects)),
      fixer(world, effects),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs).toHaveLength(2);
    expect(specs[1]?.resume).toBeUndefined();
    expect(specs[1]?.prompt).toContain(specs[0]?.prompt);
    expect(specs[1]?.prompt).toContain('undeclared-path: x');
    expect(outcome.isCommitted).toBe(true);
  });

  test('a merge base with no restart note restarts with the fixer prompt', async () => {
    const world = newWorld();
    const effects = worldEffects(world);

    effects.files.delete(`${MACHINERY}/.gaia/audit/prompts/fixer-restart.md`);
    const {call, specs} = scriptedCalls([
      sessionless(idle, {isOk: false}),
      fixer(world, effects),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[1]?.prompt).toContain(specs[0]?.prompt);
    expect(specs[1]?.prompt).toContain(
      'declare in your result every path an earlier call changed'
    );
    expect(specs[1]?.prompt).toContain('security test files: none');
    expect(outcome.isCommitted).toBe(true);
  });

  test('an idle first call with no session restarts without the idle follow-up', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      sessionless(idle),
      fixer(world, effects),
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(specs[1]?.prompt).toContain(specs[0]?.prompt);
    expect(specs[1]?.prompt).not.toContain('You changed no file');
  });

  test.each([{isOk: false}, {isOk: true}])(
    'a restart that also starts no session abandons the fix (isOk: $isOk)',
    async ({isOk}) => {
      const world = newWorld();
      const effects = worldEffects(world);
      const unnamed = sessionless(idle, {isOk});
      const {call, specs} = scriptedCalls([unnamed, unnamed]);
      const context = flowContext(effects, call);
      const outcome = await runFix(context, 'round-1', [finding()]);

      expect(specs).toHaveLength(2);
      expect(outcome.isCommitted).toBe(false);
      expect(resets(effects.runs)).toBe(1);
      expect(context.state.fixes[0]?.outcome).toContain(
        'the fixer started no session'
      );
    }
  );

  test('a rate-limited fixer stops the audit as interrupted and resets the tree', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([() => ({isOk: false, isRateLimited: true})]);

    await expect(
      runFix(flowContext(effects, call), 'round-1', [finding()])
    ).rejects.toEqual(
      new AuditStop('interrupted', 'fixer-1-1 hit a rate limit')
    );
    expect(resets(effects.runs)).toBe(1);
  });

  test('a verifier refusal gets one continuation and records a lost test', async () => {
    const world = newWorld({verdicts: [['test-deleted: src/a.test.ts'], []]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(outcome.isCommitted).toBe(true);
    expect(specs[1]?.prompt).toContain('test-deleted: src/a.test.ts');
    expect(context.state.tests).toEqual([
      'A fix attempt in round 1 was refused: it deleted a test.',
    ]);
  });

  test('a test lost on both attempts is noted once, then the round is abandoned', async () => {
    const world = newWorld({
      verdicts: [
        ['test-deleted: src/a.test.ts'],
        ['test-deleted: src/a.test.ts'],
      ],
    });
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(context.state.tests).toEqual([
      'A fix attempt in round 1 was refused: it deleted a test.',
      'Fix round 1 was abandoned (the fix verifier refused it); none of its fixes was committed.',
    ]);
  });

  test('a second verifier refusal abandons the fix and resets the tree', async () => {
    const world = newWorld({
      verdicts: [['undeclared-path: x'], ['undeclared-path: x']],
    });
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const target = finding();
    const outcome = await runFix(context, 'round-1', [target]);

    expect(outcome.isCommitted).toBe(false);
    expect(target.outcome).toBe('open');
    expect(resets(effects.runs)).toBe(1);
    expect(commits(world)).toHaveLength(0);
    expect(context.state.fixes[0]?.outcome).toBe(
      'not committed: the fix verifier refused it'
    );
  });

  test('a git add that refuses abandons the fix', async () => {
    const world = newWorld({addExit: 128});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call);
    const target = finding();
    const outcome = await runFix(context, 'round-1', [target]);

    expect(outcome.isCommitted).toBe(false);
    expect(resets(effects.runs)).toBe(1);
    expect(context.state.fixes[0]?.outcome).toMatch(/git add refused/);
  });

  test('a commit a hook refuses abandons the fix', async () => {
    const world = newWorld({commitExit: 1});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call);
    const target = finding();
    const outcome = await runFix(context, 'round-1', [target]);

    expect(outcome.isCommitted).toBe(false);
    expect(target.outcome).toBe('open');
    expect(resets(effects.runs)).toBe(1);
    expect(context.state.fixes[0]?.outcome).toMatch(/commit refused/);
  });
});

const runWith = async (
  entries: {
    changed_paths?: string[];
    disposition: string;
    protected_path?: string;
    reason?: string;
  }[],
  target = finding(),
  autonomy = false,
  hunks = ''
) => {
  const world = newWorld({hunks, protectedPaths: ['.claude/hooks/x.sh']});
  const effects = worldEffects(world);
  const {call, specs} = scriptedCalls([fixer(world, effects, {entries})]);
  const context = flowContext(effects, call, {
    isUnattendedAutonomy: autonomy,
  });

  await runFix(context, 'round-1', [target]);

  return {context, specs, target};
};

const disposedWithNotes = async (
  isLoop: boolean
): Promise<Record<string, unknown>> => {
  const world = newWorld();
  const effects = worldEffects(world);
  const {call} = scriptedCalls([fixer(world, effects)]);
  const context = flowContext(effects, call);

  if (isLoop) {
    context.loop = {isAuthored: () => true, isUnacceptedAuthored: () => true};
  }

  await runFix(context, 'round-1', [
    finding({
      failureScenario: 'an empty list throws',
      notes: [
        'cannot_fix: needs a schema change',
        'carried from the parked run at this head',
        'dispute: polish; brief: none',
      ],
    }),
  ]);

  const {entries} = JSON.parse(
    effects.files.get(`${AUDIT}/fix-1/dispositions.json`) ?? ''
  ) as {entries: Record<string, unknown>[]};

  return entries[0] ?? {};
};

describe('the fixer dispositions', () => {
  test("hands the fixer a finding's earlier decline and dispute notes apart from its failure mode in the full loop", async () => {
    expect(await disposedWithNotes(true)).toMatchObject({
      earlier_notes: [
        'cannot_fix: needs a schema change',
        'dispute: polish; brief: none',
      ],
      failure_mode: 'an empty list throws',
    });
  });

  test('hands the fixer no earlier notes on a Major outside the full loop', async () => {
    expect(await disposedWithNotes(false)).not.toHaveProperty('earlier_notes');
  });

  // Only prose findings reach the fixer as Minors; the rest are recorded.
  test('a polish dispute is recorded as polish on a Minor', async () => {
    const {target} = await runWith(
      [{disposition: 'disputed', reason: 'polish: rename only'}],
      finding({severity: 'Minor', source: PROSE_SOURCE})
    );

    expect(target.outcome).toBe('polish');
    expect(settleDispute).not.toHaveBeenCalled();
  });

  test('a polish dispute whose edit the commit shows is fixed', async () => {
    const {target} = await runWith(
      [
        {
          changed_paths: ['src/a.ts'],
          disposition: 'disputed',
          reason: 'polish: re-wrap only, made while nearby',
        },
      ],
      finding({severity: 'Minor', source: PROSE_SOURCE}),
      false,
      '@@ -3 +3 @@\n'
    );

    expect(target.outcome).toBe('fixed');
  });

  test('a cited line an earlier fix shifted is matched where it sits now', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        entries: [
          {
            changed_paths: ['src/a.ts'],
            disposition: 'disputed',
            reason: 'polish: re-wrap only, made while nearby',
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);
    const {run} = effects;

    // An earlier fix inserted ten lines above line 40; this one changes 50.
    effects.run = (command, args, options) =>
      command === 'git' && args.includes('diff') && args.includes('-U0') ?
        {
          exitCode: 0,
          stderr: '',
          stdout:
            args.includes('raised') ? '@@ -1,0 +2,10 @@\n' : '@@ -50 +50 @@\n',
        }
      : run(command, args, options);

    const target = finding({
      line: 40,
      raisedAt: 'raised',
      severity: 'Minor',
      source: PROSE_SOURCE,
    });

    await runFix(context, 'round-1', [target]);

    expect(target.outcome).toBe('fixed');
  });

  test('a polish dispute on a file committed for another line stays polish', async () => {
    const {target} = await runWith(
      [
        {
          changed_paths: ['src/a.ts'],
          disposition: 'disputed',
          reason: 'polish: rename only',
        },
      ],
      finding({severity: 'Minor', source: PROSE_SOURCE}),
      false,
      '@@ -50,2 +50,2 @@\n'
    );

    expect(target.outcome).toBe('polish');
  });

  test('a fix that rewords approved text parks with its question open, whatever the severity', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects)]);
    const context = flowContext(effects, call, {
      approvedFile: '/audit/approved.md',
    });
    const {files, run} = effects;

    files.set('/audit/approved.md', 'The wording a person approved.\n');

    // HEAD holds the sentence in a page the fixed tree no longer shows it in.
    effects.run = (command, args, options) => {
      if (command === 'git' && args.includes('grep')) {
        return {exitCode: 0, stderr: '', stdout: 'HEAD:wiki/page.md\0'};
      }

      if (command === 'git' && args.includes('HEAD:wiki/page.md')) {
        return {
          exitCode: 0,
          stderr: '',
          stdout: 'The wording a person approved.\n',
        };
      }

      return run(command, args, options);
    };

    const target = finding({severity: 'Minor', source: PROSE_SOURCE});

    await expect(runFix(context, 'review', [target])).rejects.toThrow(
      'a fix would change maintainer-approved wording'
    );
    expect(target.outcome).toBe('open');
    expect(target.question).toContain('The wording a person approved.');
  });

  test.each(['Critical', 'Major'] as const)(
    'a polish dispute of a %s goes to the dispute call',
    async (severity) => {
      const {target} = await runWith(
        [{disposition: 'disputed', reason: 'polish: rename only'}],
        finding({severity})
      );

      expect(target.outcome).not.toBe('polish');
      expect(settleDispute).toHaveBeenCalledWith(
        expect.anything(),
        target,
        'polish: rename only'
      );
    }
  );

  test('any other dispute goes to the dispute call', async () => {
    const {target} = await runWith([
      {disposition: 'disputed', reason: 'the brief says otherwise'},
    ]);

    expect(settleDispute).toHaveBeenCalledWith(
      expect.anything(),
      target,
      'the brief says otherwise'
    );
  });

  test('cannot_fix keeps a Major open and records a Minor', async () => {
    const major = await runWith([{disposition: 'cannot_fix', reason: 'no'}]);
    const minor = await runWith(
      [{disposition: 'cannot_fix', reason: 'no'}],
      finding({severity: 'Minor', source: PROSE_SOURCE})
    );

    expect(major.target.outcome).toBe('open');
    expect(minor.target.outcome).toBe('recorded');
  });

  test('a fixed claim the committed tree does not show reopens', async () => {
    const {target} = await runWith(
      [{changed_paths: ['src/elsewhere.ts'], disposition: 'fixed'}],
      finding({summary: 'a defect src/elsewhere.ts shares'})
    );

    expect(target.outcome).toBe('open');
    expect(target.notes.join(' ')).toMatch(/does not show/);
  });

  test('a confirmed protected path marks a Critical or Minor protected and keeps a Major open for the judge', async () => {
    const entries = [
      {
        disposition: 'cannot_fix',
        protected_path: '.claude/hooks/x.sh',
        reason: 'hook edit',
      },
    ];
    const major = await runWith(entries, finding(), true);
    const critical = await runWith(
      entries,
      finding({severity: 'Critical'}),
      true
    );

    const minor = await runWith(
      entries,
      finding({severity: 'Minor', source: PROSE_SOURCE}),
      true
    );

    expect(major.specs[0]?.prompt).toContain('protected_path');
    expect(major.target.outcome).toBe('open');
    expect(major.target.notes[0]).toMatch(/^protected path: /);
    expect(critical.target.outcome).toBe('protected');
    expect(minor.target.outcome).toBe('protected');
    expect(critical.target.notes[0]).toMatch(
      /^protected path: \.claude\/hooks\/x\.sh/
    );
  });

  test.each(['Critical', 'Major', 'Minor'] as const)(
    'an unreadable protected set is treated as protected for a %s',
    async (severity) => {
      const world = newWorld();
      const effects = worldEffects(world);
      const answer = effects.run.bind(effects);

      // The matcher exits 2 when the protected set cannot be read.
      effects.run = (command, args, options) =>
        args[2] === 'confirm-protected-path' ?
          fail('protected set unreadable', 2)
        : answer(command, args, options);

      // A Minor reaches the fixer only from the prose check.
      const target = finding({severity, source: PROSE_SOURCE});
      const {call} = scriptedCalls([
        fixer(world, effects, {
          entries: [
            {
              disposition: 'cannot_fix',
              protected_path: 'src/free.ts',
              reason: 'looks protected',
            },
          ],
        }),
      ]);

      await runFix(
        flowContext(effects, call, {isUnattendedAutonomy: true}),
        'round-1',
        [target]
      );

      expect(target.notes[0]).toMatch(/^protected path: src\/free\.ts/);
      expect(target.notes.join(' ')).not.toMatch(/cannot_fix/);
      expect(target.outcome).toBe(severity === 'Major' ? 'open' : 'protected');
    }
  );

  test('an unconfirmed protected path is an ordinary cannot_fix', async () => {
    const {target} = await runWith(
      [
        {
          disposition: 'cannot_fix',
          protected_path: 'src/free.ts',
          reason: 'not really',
        },
      ],
      finding({severity: 'Minor', source: PROSE_SOURCE}),
      true
    );

    expect(target.outcome).toBe('recorded');
    expect(target.notes[0]).toMatch(/^cannot_fix/);
  });
});

describe('the security writer', () => {
  const behaviors = [{behavior: 'only owners read', kind: 'access'}];
  const testFile = 'apps/web/app/routes/x.test.ts';

  test('a written test that passes is committed with the fix', async () => {
    const world = newWorld();
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs[1]).toMatchObject({
      agent: 'security-test-writer',
      kind: 'security-writer',
      shape: 'agentWrite',
    });
    expect(outcome.isCommitted).toBe(true);
    expect(world.runs).toContainEqual([
      'pnpm',
      '-C',
      'apps/web',
      'exec',
      'vitest',
      'run',
      'app/routes/x.test.ts',
    ]);
    expect(context.state.securityTests).toEqual([
      expect.objectContaining({file: testFile, status: 'passing'}),
    ]);
  });

  test('a written test runs from the package that owns it', async () => {
    const cliTestFile = '.gaia/cli/src/audit/__tests__/x.test.ts';
    const world = newWorld();
    const effects = worldEffects(world);

    effects.files.set('/tree/.gaia/cli/package.json', '{}');

    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: cliTestFile, status: 'written'}),
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(world.runs).toContainEqual([
      'pnpm',
      '-C',
      '.gaia/cli',
      'exec',
      'vitest',
      'run',
      'src/audit/__tests__/x.test.ts',
    ]);
  });

  test('a writer edit refused twice is held out', async () => {
    const world = newWorld({writerChecks: [1, 1], writerDelta: [testFile]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      idle,
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(specs[2]?.resume).toBe('security-writer-session');
    expect(context.state.tests).toEqual([
      'A security test edit was refused and reverted.',
    ]);
    expect(effects.files.get(`${AUDIT}/events.jsonl`)).toContain(
      '"behavior":"only owners read"'
    );
    expect(effects.runs.some((run) => run.command === 'rm')).toBe(true);
  });

  test('a test red after one code fix is held out for the judge', async () => {
    const world = newWorld({securityRuns: [1, 1]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs[2]?.prompt).toContain('A security test written for this fix');
    expect(outcome.heldOut).toHaveLength(1);
    expect(outcome.heldOut[0]).toMatchObject({
      challenger: 'stands',
      file: testFile,
      severity: 'Major',
    });
    expect(context.state.findings).toContain(outcome.heldOut[0]);
    expect(context.state.securityTests).toEqual([
      expect.objectContaining({file: testFile, status: 'held-out'}),
    ]);
  });

  test("a fixer restarted after the writer is told the writer's tests are not its own", async () => {
    const world = newWorld({securityRuns: [1, 0]});
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call, specs} = scriptedCalls([
      sessionless(fixer(world, effects, {behaviors})),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(specs[2]?.prompt).toContain(
      `never edit or declare them: ${testFile}`
    );
  });

  test('the PR comment counts a held-out security test, never naming its file or title', async () => {
    const world = newWorld({securityRuns: [1, 1]});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    const title = 'refuses a stranger';

    expect(context.state.securityTests).toEqual([
      {file: testFile, status: 'held-out', title},
    ]);

    const comment = renderComment({
      ...context.state,
      calls: [],
      head: 'a'.repeat(40),
      isSpecialistRequested: false,
      pricedCalls: [],
      reason: '',
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 1,
    });

    expect(comment).toContain(
      'Tests: 1 security test fails after one code fix and was held out of the commit.'
    );
    expect(comment).not.toContain(testFile);
    expect(comment).not.toContain(title);
    expect(comment).toContain(
      'Diverted security findings: 1, 1 not fixed (recorded locally, not shown).'
    );
  });

  test('an abandoned fix round claims no security tests and says why it was abandoned', async () => {
    const world = newWorld({gate: {unit: [1, 1]}});
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(outcome.isCommitted).toBe(false);

    const comment = renderComment({
      ...context.state,
      calls: [],
      head: 'a'.repeat(40),
      isSpecialistRequested: false,
      pricedCalls: [],
      reason: '',
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 1,
    });

    expect(comment).not.toContain('for the fixes');
    expect(comment).not.toContain(testFile);
    expect(comment).toContain(
      "- Fix round 1 was abandoned (gate failed at unit; the untracked files it left are in fix-1/left-files in the run's audit folder); none of its fixes was committed."
    );
  });

  test('an abandoned fix round leaves no held-out finding standing for a test the reset took out of the tree', async () => {
    const world = newWorld({gate: {unit: [1, 1]}, securityRuns: [1, 1]});
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);
    const raised = context.state.findings.filter(
      (entry) => entry.file === testFile
    );

    expect(outcome.isCommitted).toBe(false);
    expect(outcome.heldOut).toEqual([]);
    expect(raised.map((entry) => entry.outcome)).toEqual(['recorded']);

    // Even with every other finding settled, the proven hole blocks clean.
    for (const entry of context.state.findings) {
      if (entry.outcome === 'open') entry.outcome = 'fixed';
    }

    expect(() => {
      settleLeftovers(context);
    }).toThrow(
      new AuditStop(
        'parked',
        'an abandoned fix discarded a failing security test (recorded locally)'
      )
    );
    expect(effects.files.get(`${AUDIT}/events.jsonl`)).toContain(
      `"finding":"${raised[0]?.id ?? ''}"`
    );
  });

  test.each([
    ['git add', 'git add refused'],
    ['a commit hook', 'commit refused'],
    ['the fix verifier', 'the fix verifier refused it'],
  ] as const)(
    'an abandoned fix that %s refused gives its findings the public label, never the raw output',
    async (source, label) => {
      const raw = 'SECRET-OUTPUT /private/diverted-file.ts';
      const world = newWorld({
        addExit: source === 'git add' ? 128 : 0,
        commitExit: source === 'a commit hook' ? 1 : 0,
        verdicts:
          source === 'the fix verifier' ?
            [[`undeclared-path: ${raw}`], [`undeclared-path: ${raw}`]]
          : [],
      });
      const effects = worldEffects(world);
      const {run, runAsync} = effects;

      // The world's refusals print a bare word; these print `raw` instead.
      effects.run = (command, args, options) => {
        const result = run(command, args, options);
        const isRefusedAdd = args.includes('add') && result.exitCode !== 0;

        return isRefusedAdd ? {...result, stderr: raw} : result;
      };

      effects.runAsync = async (command, args, options) => {
        const result = await runAsync(command, args, options);
        const isRefusedCommit =
          args.includes('commit') && result.exitCode !== 0;

        return isRefusedCommit ? {...result, stderr: raw} : result;
      };

      const fix = fixer(world, effects);
      const {call} = scriptedCalls([
        fix,
        // Only the verifier gets a second fixer attempt.
        ...(source === 'the fix verifier' ? [fix] : []),
      ]);
      const context = flowContext(effects, call);
      const target = finding();

      await runFix(context, 'round-1', [target]);

      // The judge reads the notes and publishes its ruling.
      expect(target.notes).toContain(`fix 1 failed: ${label}`);
      expect(JSON.stringify(target.notes)).not.toContain('SECRET-OUTPUT');
      expect(JSON.stringify(context.state.tests)).not.toContain(
        'SECRET-OUTPUT'
      );
    }
  );

  test('a held-out security test finding keeps its path out of the comment, finding markers and leftovers', async () => {
    const world = newWorld({securityRuns: [1, 1]});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(outcome.heldOut).toEqual([
      expect.objectContaining({file: testFile}),
    ]);
    expect(context.state.findings).toContain(outcome.heldOut[0]);

    // The outcome settleLeftovers carries a finding into the leftovers with,
    // so only the diversion keeps this one out of them.
    for (const held of outcome.heldOut) held.outcome = 'recorded';
    settleLeftovers(context);

    const comment = renderComment({
      ...context.state,
      calls: [],
      head: 'a'.repeat(40),
      isSpecialistRequested: false,
      pricedCalls: [],
      reason: '',
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 1,
    });

    const between = (start: string, end: string): string => {
      const from = comment.indexOf(start);
      const to = comment.indexOf(end, from);

      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeGreaterThan(from);

      return comment.slice(from, to);
    };
    const findingMarkers = between(FINDINGS_START, FINDINGS_END);
    const leftovers = between(
      '<!-- gaia-audit-leftovers:start -->',
      '<!-- gaia-audit-leftovers:end -->'
    );

    expect(comment).not.toContain(testFile);
    expect(findingMarkers).not.toContain(testFile);
    expect(findingMarkers).toContain('<!-- gaia-audit-diverted: 1 -->');
    expect(leftovers).not.toContain(testFile);
    expect(
      context.state.leftovers.some((leftover) => leftover.path === testFile)
    ).toBe(false);
    expect(comment).toContain(
      'Diverted security findings: 1, 1 not fixed (recorded locally, not shown).'
    );
  });

  test('a sibling path the fixer reports for a security finding is recorded as a security finding, out of the public comment', async () => {
    const siblingFile = 'src/sibling-of-a-security-hole.ts';
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        entries: [
          {
            changed_paths: ['src/a.ts'],
            disposition: 'fixed',
            siblings: [siblingFile],
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding({isSecurity: true})]);

    const sibling = context.state.findings.find(
      (entry) => entry.file === siblingFile
    );

    expect(sibling).toEqual(expect.objectContaining({isSecurity: true}));

    settleLeftovers(context);

    const comment = renderComment({
      ...context.state,
      calls: [],
      head: 'a'.repeat(40),
      isSpecialistRequested: false,
      pricedCalls: [],
      reason: '',
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 1,
    });

    expect(comment).not.toContain(siblingFile);
    expect(
      context.state.leftovers.some((leftover) => leftover.path === siblingFile)
    ).toBe(false);
  });

  test('a stale reference path the fixer reports for a security finding is recorded as a security finding, out of the public comment and leftovers', async () => {
    const staleFile = 'src/names-a-security-hole.ts';
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        entries: [
          {
            changed_paths: ['src/a.ts'],
            disposition: 'fixed',
            stale_references: [staleFile],
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding({isSecurity: true})]);

    const stale = context.state.findings.find(
      (entry) => entry.file === staleFile
    );

    expect(stale).toEqual(expect.objectContaining({isSecurity: true}));

    settleLeftovers(context);

    const comment = renderComment({
      ...context.state,
      calls: [],
      head: 'a'.repeat(40),
      isSpecialistRequested: false,
      pricedCalls: [],
      reason: '',
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 1,
    });

    expect(comment).not.toContain(staleFile);
    expect(
      context.state.leftovers.some((leftover) => leftover.path === staleFile)
    ).toBe(false);
  });

  test('cannot_write is recorded', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {
        reason: 'no entry point',
        status: 'cannot_write',
      }),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(context.state.tests).toEqual([
      'A security test could not be written.',
    ]);

    const events = effects.files.get(`${AUDIT}/events.jsonl`) ?? '';

    expect(events).toContain('"behavior":"only owners read"');
    expect(events).toContain('"reason":"no entry point"');
  });

  test('two behaviors that cannot be written leave one public note and two local events', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [
          {behavior: 'only owners read', kind: 'access'},
          {behavior: 'tokens are never logged', kind: 'secrets'},
        ],
      }),
      writer(world, effects, {
        reason: 'no entry point',
        status: 'cannot_write',
      }),
      writer(world, effects, {reason: 'no logger', status: 'cannot_write'}),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(context.state.tests).toEqual([
      'A security test could not be written.',
    ]);

    const events = effects.files.get(`${AUDIT}/events.jsonl`) ?? '';

    expect(events).toContain('"behavior":"only owners read"');
    expect(events).toContain('"behavior":"tokens are never logged"');
  });

  test.for<{
    note: string;
    path: string;
    status: string;
    worldOptions: Partial<World>;
  }>([
    {
      note: 'A security test could not be written.',
      path: 'cannot_write',
      status: 'cannot_write',
      worldOptions: {},
    },
    {
      note: 'A security test edit was refused and reverted.',
      path: 'a refused edit',
      status: 'written',
      worldOptions: {writerChecks: [1, 1], writerDelta: [testFile]},
    },
  ])(
    "the behavior's kind stays in the local event log, never the public PR comment ($path)",
    async ({note, status, worldOptions}) => {
      const world = newWorld(worldOptions);
      const effects = worldEffects(world);
      const {call, specs} = scriptedCalls([
        fixer(world, effects, {
          behaviors: [{behavior: 'only owners read', kind: 'access'}],
        }),
        writer(world, effects, {
          file: testFile,
          reason: 'no entry point',
          status,
        }),
        idle,
      ]);
      const context = flowContext(effects, call);

      await runFix(context, 'round-1', [finding()]);

      expect(specs[1]?.prompt).toContain('access');
      expect(context.state.tests).toEqual([note]);
      expect(effects.files.get(`${AUDIT}/events.jsonl`)).toContain(
        '"behaviorKind":"access"'
      );

      const comment = renderComment({
        ...context.state,
        calls: [],
        head: 'a'.repeat(40),
        isSpecialistRequested: false,
        pricedCalls: [],
        reason: '',
        stoppingFindings: [],
        verdict: 'clean',
        wallSeconds: 1,
      });

      expect(comment).toContain(note);
      expect(comment).not.toContain('access');
    }
  );
});

describe('the fix-tier gate', () => {
  test('a failing step gets one fixer repair', async () => {
    const world = newWorld({gate: {unit: [1]}});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[1]?.prompt).toContain('failed at its unit step');
    expect(outcome.isCommitted).toBe(true);
  });

  test('the same step failing after its repair abandons the fix', async () => {
    const world = newWorld({gate: {unit: [1, 1]}});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const target = finding({severity: 'Critical'});
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      target,
    ]);

    expect(outcome.isCommitted).toBe(false);
    expect(target.outcome).toBe('open');
  });

  test('a fix gets at most two repairs across steps', async () => {
    const world = newWorld({gate: {lint: [1], typecheck: [1], unit: [1]}});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs).toHaveLength(3);
    expect(outcome.isCommitted).toBe(false);
    expect(context.state.fixes[0]?.outcome).toBe(
      'not committed: gate failed at unit'
    );
  });

  test('the release manifest repair does not count against the two', async () => {
    const world = newWorld({gate: {lint: [1], unit: [1]}});
    const effects = worldEffects(world);
    const {runAsync} = effects;
    // The round-open check, then the first gate run; later runs are clean.
    const manifestExits = [0, 1];

    effects.runAsync = async (command, args, options) =>
      args.includes('--check') ?
        {exitCode: manifestExits.shift() ?? 0, stderr: '', stdout: ''}
      : runAsync(command, args, options);
    const {call, specs} = scriptedCalls([
      fixer(world, effects),
      fixer(world, effects),
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call, {isMaintainerRepo: true});
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs[2]?.prompt).toContain('failed at its release-manifest step');
    expect(specs).toHaveLength(4);
    expect(outcome.isCommitted).toBe(true);
  });

  test("a release manifest failure naming a writer's test goes to the fixer", async () => {
    const testFile = 'apps/web/app/routes/x.test.ts';
    const world = newWorld();
    const effects = worldEffects(world);
    const {runAsync} = effects;
    // The round-open check, then the first gate run; later runs are clean.
    const report = {
      exitCode: 1,
      stderr: '',
      stdout: `{"drift":[],"extra":[],"missing":[{"file":"${testFile}"}],"regionDrift":[]}`,
    };
    const manifestChecks = [ok(), report];

    effects.runAsync = async (command, args, options) =>
      args.includes('--check') ?
        (manifestChecks.shift() ?? ok())
      : runAsync(command, args, options);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const outcome = await runFix(
      flowContext(effects, call, {isMaintainerRepo: true}),
      'round-1',
      [finding()]
    );

    expect(specs[2]?.prompt).toContain('failed at its release-manifest step');
    expect(specs[2]?.prompt).not.toContain('a test you wrote');
    expect(outcome.isCommitted).toBe(true);
  });

  test.each([
    ['earns one more after another step is repaired', [0, 1, 0, 1], 3, true],
    ['is not repaired twice in a row', [0, 1, 1], 1, false],
  ])(
    'the release manifest step %s',
    async (_name, exits, repairs, isCommitted) => {
      const world = newWorld({gate: {typecheck: [1]}});
      const effects = worldEffects(world);
      const {runAsync} = effects;
      const manifestExits = [...exits];

      effects.runAsync = async (command, args, options) =>
        args.includes('--check') ?
          {exitCode: manifestExits.shift() ?? 0, stderr: '', stdout: ''}
        : runAsync(command, args, options);
      const {call, specs} = scriptedCalls(
        Array.from({length: repairs + 1}, () => fixer(world, effects))
      );
      const outcome = await runFix(
        flowContext(effects, call, {isMaintainerRepo: true}),
        'round-1',
        [finding()]
      );

      expect(specs).toHaveLength(repairs + 1);
      expect(outcome.isCommitted).toBe(isCommitted);
    }
  );

  test("a failure naming a writer's test goes back to that writer", async () => {
    const testFile = 'apps/web/app/routes/x.test.ts';
    const world = newWorld({
      gate: {lint: [1]},
      gateOutput: {lint: `${testFile}: unused variable`},
    });
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [{behavior: 'only owners read', kind: 'access'}],
      }),
      writer(world, effects, {file: testFile, status: 'written'}),
      idle,
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);

    expect(specs[2]).toMatchObject({
      agent: 'security-test-writer',
      resume: 'security-writer-session',
    });
    expect(specs[2]?.prompt).toContain(
      `failed at its lint step on ${testFile}`
    );
    expect(outcome.isCommitted).toBe(true);
  });
});

describe('repairFinalGate', () => {
  test('a passing final tier commits nothing', async () => {
    const world = newWorld();
    const {call, specs} = scriptedCalls([]);
    const outcome = await repairFinalGate(
      flowContext(worldEffects(world), call)
    );

    expect(outcome.isCommitted).toBe(false);
    expect(specs).toHaveLength(0);
    expect(ranGateSteps(world)).toEqual(['e2e', 'dev-smoke', 'build']);
  });

  test('a failing step is repaired through a committed fix', async () => {
    const world = newWorld({gate: {build: [1]}});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([fixer(world, effects, {entries: []})]);
    const context = flowContext(effects, call);
    const outcome = await repairFinalGate(context);

    expect(outcome).toMatchObject({after: 'head-2', isCommitted: true});
    expect(specs[0]?.prompt).toContain('dispositions.json');
    expect(context.state.findings[0]).toMatchObject({
      outcome: 'fixed',
      source: 'final-gate',
    });
  });

  test('a refused step parks with no repair', async () => {
    // Read from the wrapper, so its refusal code and the gate's cannot drift.
    const wrapper = readFileSync(
      new URL(
        '../../../../../apps/web/.playwright/storybook-run.ts',
        import.meta.url
      ),
      'utf8'
    );
    const refusedExitCode = Number(
      /const REFUSED_EXIT_CODE = (\d+);/.exec(wrapper)?.[1]
    );
    const world = newWorld({gate: {e2e: [refusedExitCode]}});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([]);

    await expect(
      repairFinalGate(flowContext(effects, call))
    ).rejects.toMatchObject({
      isUnfinishedOnly: true,
      message: expect.stringContaining('final gate: e2e was refused'),
      verdict: 'parked',
    });
    expect(specs).toHaveLength(0);
    expect(effects.files.get(`${AUDIT}/events.jsonl`)).toMatch(
      /"failed":"e2e".*"kind":"gate"|"kind":"gate".*"failed":"e2e"/
    );
  });

  test('a step still failing after its repair parks', async () => {
    const world = newWorld({gate: {e2e: [1, 1]}});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects, {entries: []})]);

    await expect(
      repairFinalGate(flowContext(effects, call))
    ).rejects.toMatchObject({
      isUnfinishedOnly: false,
      message: 'final gate: e2e',
      verdict: 'parked',
    });
  });
});

describe('excludeUntracked', () => {
  test('excludes untracked output in the exclude file git reports for the tree, and releases it', () => {
    const world = newWorld({untracked: ['uploads/a.png', 'uploads/b.png']});
    const effects = worldEffects(world);
    const context = flowContext(effects, scriptedCalls([]).call);

    effects.files.set('/tree/.git/info/exclude', '/mine.log\n');
    excludeUntracked(context);

    expect(effects.files.get('/tree/.git/info/exclude')).toBe(
      '/mine.log\n# gaia audit exclusions start audit\n/uploads/a.png\n/uploads/b.png\n# gaia audit exclusions end audit\n'
    );

    releaseExcluded(context);

    expect(effects.files.get('/tree/.git/info/exclude')).toBe('/mine.log\n');
  });

  test('lists paths NUL-separated and escapes pattern characters, so each line hides exactly its path', () => {
    const world = newWorld({untracked: ['notes/café.md', 'draft[1]*?.md']});
    const effects = worldEffects(world);

    excludeUntracked(flowContext(effects, scriptedCalls([]).call));

    expect(
      effects.runs.some(
        ({args}) => args.includes('ls-files') && args.includes('-z')
      )
    ).toBe(true);
    expect(effects.files.get('/tree/.git/info/exclude')).toBe(
      '# gaia audit exclusions start audit\n/notes/café.md\n/draft\\[1\\]\\*\\?.md\n# gaia audit exclusions end audit\n'
    );
  });

  // Another worktree's audit writes its block while this one waits for the lock,
  // so an edit of text read before the wait would drop it.
  test.each<[string, (context: FlowContext) => () => void]>([
    [
      'excluding',
      (context) => () => {
        excludeUntracked(context);
      },
    ],
    ['taking one back', (context) => excludeUntracked(context)],
    [
      'releasing',
      (context) => {
        excludeUntracked(context);

        return () => {
          releaseExcluded(context);
        };
      },
    ],
  ])('%s keeps a block another audit just wrote', (_name, arrange) => {
    const exclude = '/tree/.git/info/exclude';
    const effects = worldEffects(newWorld({untracked: ['uploads/a.png']}));
    const context = flowContext(effects, scriptedCalls([]).call);
    const locks: string[] = [];
    const atEnd: (string | undefined)[] = [];
    const other = '# another audit\n/notes.md\n';

    effects.files.set(exclude, '/mine.log\n');

    const act = arrange(context);

    effects.exclusively = (lockFile, section) => {
      locks.push(lockFile);
      effects.appendFile(exclude, other);

      const result = section();

      atEnd.push(effects.files.get(exclude));

      return result;
    };
    act();

    expect(locks).toEqual([`${exclude}.gaia-lock`]);
    expect(effects.files.get(exclude)).toContain(other);
    expect(effects.files.get(exclude)).toBe(atEnd[0]);
  });

  test('starts the block on its own line when the exclude file lacks a final newline', () => {
    const world = newWorld({untracked: ['uploads/a.png']});
    const effects = worldEffects(world);
    const context = flowContext(effects, scriptedCalls([]).call);

    effects.files.set('/tree/.git/info/exclude', '/mine.log');
    excludeUntracked(context);

    expect(effects.files.get('/tree/.git/info/exclude')).toBe(
      '/mine.log\n# gaia audit exclusions start audit (after an added newline)\n/uploads/a.png\n# gaia audit exclusions end audit\n'
    );

    releaseExcluded(context);

    expect(effects.files.get('/tree/.git/info/exclude')).toBe('/mine.log');
  });

  test.each([
    ['no final newline', '/mine.log'],
    ['a final newline', '/mine.log\n'],
    ['nothing in it', ''],
  ])(
    'releasing the blocks of several rounds restores a file with %s byte for byte',
    (_name, before) => {
      const exclude = '/tree/.git/info/exclude';
      const world = newWorld();
      const effects = worldEffects(world);
      const context = flowContext(effects, scriptedCalls([]).call);

      effects.files.set(exclude, before);

      for (const file of ['uploads/a.png', 'uploads/b.png', 'uploads/c.png']) {
        world.untracked = [file];
        excludeUntracked(context);
      }

      releaseExcluded(context);

      expect(effects.files.get(exclude)).toBe(before);
    }
  );

  test.each<[string, string, string]>([
    ['a last line with no newline', '/mine.log', '/mine.log'],
    ['a final newline', '/mine.log\n', '/mine.log\n'],
    ['nothing', '', ''],
  ])(
    'taking a block back restores a file ending in %s byte for byte',
    (_name, before, after) => {
      const exclude = '/tree/.git/info/exclude';
      const effects = worldEffects(newWorld({untracked: ['uploads/a.png']}));
      const context = flowContext(effects, scriptedCalls([]).call);

      effects.files.set(exclude, before);
      excludeUntracked(context)();

      expect(effects.files.get(exclude)).toBe(after);
    }
  );

  test('a block another audit appended after keeps its line break when this one is taken back or released', () => {
    const exclude = '/tree/.git/info/exclude';
    const other = '# another audit\n/notes.md\n';

    for (const restore of ['take back', 'release'] as const) {
      const effects = worldEffects(newWorld({untracked: ['uploads/a.png']}));
      const context = flowContext(effects, scriptedCalls([]).call);

      effects.files.set(exclude, '/mine.log');

      const takeBack = excludeUntracked(context);

      effects.appendFile(exclude, other);

      if (restore === 'take back') takeBack();
      else releaseExcluded(context);

      expect(effects.files.get(exclude)).toBe(`/mine.log\n${other}`);
    }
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
