import {beforeEach, describe, expect, test, vi} from 'vitest';
import {settleDispute} from '../brief-dispute.js';
import {runFix} from '../fix.js';
import {PROSE_SOURCE} from '../state.js';
import type {Finding} from '../state.js';
import {fail, ok} from './fake-effects.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

vi.mock(import('../brief-dispute.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  settleDispute: vi.fn(async () => {}),
}));

beforeEach(() => {
  vi.mocked(settleDispute).mockClear();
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
  severity: Finding['severity']
): Promise<Record<string, unknown>> => {
  const world = newWorld();
  const effects = worldEffects(world);
  const {call} = scriptedCalls([fixer(world, effects)]);
  const context = flowContext(effects, call, {
    isUnacceptedAuthored: () => true,
  });

  await runFix(context, 'round-1', [
    finding({
      failureScenario: 'an empty list throws',
      notes: [
        'cannot_fix: needs a schema change',
        'carried from the parked run at this head',
        'dispute: polish; brief: none',
      ],
      severity,
    }),
  ]);

  const {entries} = JSON.parse(
    effects.files.get(`${AUDIT}/fix-1/dispositions.json`) ?? ''
  ) as {entries: Record<string, unknown>[]};

  return entries[0] ?? {};
};

describe('the fixer dispositions', () => {
  test("hands the fixer an authored Minor's earlier decline and dispute notes apart from its failure mode", async () => {
    expect(await disposedWithNotes('Minor')).toMatchObject({
      earlier_notes: [
        'cannot_fix: needs a schema change',
        'dispute: polish; brief: none',
      ],
      failure_mode: 'an empty list throws',
    });
  });

  test('hands the fixer no earlier notes on a Major', async () => {
    expect(await disposedWithNotes('Major')).not.toHaveProperty(
      'earlier_notes'
    );
  });

  test('hands the fixer the files a finding lists, and none for one that lists none', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([fixer(world, effects)]);

    await runFix(flowContext(effects, call), 'round-1', [
      finding({fixFiles: ['src/b.ts', 'new: src/c.ts']}),
      finding({id: 'review#2'}),
    ]);

    const {entries} = JSON.parse(
      effects.files.get(`${AUDIT}/fix-1/dispositions.json`) ?? ''
    ) as {entries: Record<string, unknown>[]};

    expect(entries.map((entry) => entry.fix_files)).toEqual([
      ['src/b.ts', 'new: src/c.ts'],
      undefined,
    ]);
  });

  test.each<[string, string, object]>([
    ['the line moved to', '@@ -2,0 +3,2 @@', {line: 7}],
    [
      'it was raised at, with that commit, when the line is gone',
      '@@ -5 +5 @@',
      {line: 5, line_commit: 'raised-0'},
    ],
  ])('gives the fixer the line %s', async (_name, hunks, place) => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {files, run} = effects;

    // The hunks exist only from the commit that raised it to the one being
    // fixed, of its own file.
    effects.run = (command, args, options) => {
      const isItsDiff = args
        .join(' ')
        .endsWith('raised-0 head-1 -- :(literal)src/a.ts');

      return isItsDiff ? ok(hunks) : run(command, args, options);
    };

    const {call} = scriptedCalls([fixer(world, effects)]);

    const context = flowContext(effects, call, {
      isUnacceptedAuthored: () => true,
    });

    await runFix(context, 'round-1', [
      finding({
        line: 5,
        raisedAt: 'raised-0',
        severity: 'Minor',
        trackedFile: 'src/a.ts',
      }),
    ]);

    const {entries} = JSON.parse(
      files.get(`${AUDIT}/fix-1/dispositions.json`) ?? ''
    ) as {entries: Record<string, unknown>[]};

    expect({
      line: entries[0]?.line,
      line_commit: entries[0]?.line_commit,
    }).toEqual({line_commit: undefined, ...place});
  });

  // With no authorship reader in the context, only a prose finding reaches the
  // fixer as a Minor.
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
      (
        command === 'git' &&
        args.includes('diff') &&
        args.includes('--unified=0')
      ) ?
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
    expect(context.state.isQuestionPark).toBe(true);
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

  test.each<[string, string, Finding['outcome'], Partial<Finding>?]>([
    ['confirmed', 'REPAIRED: src/a.ts:3 returns first', 'fixed'],
    [
      'confirmed for a Minor',
      'REPAIRED: src/a.ts:3 returns first',
      'fixed',
      {severity: 'Minor', source: PROSE_SOURCE},
    ],
    ['rejected', 'STILL-POSSIBLE: src/a.ts:3 still reads it', 'open'],
    ['unanswered', '', 'open'],
  ])(
    'an already-repaired dispute in the fixer result ends by its check: %s',
    async (_name, reply, outcome, overrides = {}) => {
      const actual = await vi.importActual<{
        settleDispute: typeof settleDispute;
      }>('../brief-dispute.js');

      vi.mocked(settleDispute).mockImplementationOnce(actual.settleDispute);

      const world = newWorld();
      const effects = worldEffects(world);
      const fix = scriptedCalls([
        fixer(world, effects, {
          entries: [
            {
              disposition: 'disputed',
              reason: 'already-repaired: src/a.ts:3 rejects it',
            },
          ],
        }),
      ]);
      const asked: string[] = [];
      const context = flowContext(effects, async (spec) => {
        if (spec.kind !== 'dispute') return fix.call(spec);

        asked.push(spec.step);

        const result = await scriptedCalls([() => ({})]).call(spec);

        return {
          ...result,
          result:
            spec.step.startsWith('repaired-') ?
              reply
            : 'BRIEF-REQUIRES: "Q2: reject it"',
        };
      });

      // The real dispute call reads its prompts from the machinery.
      const {readFile} = effects;

      effects.readFile = (file) =>
        readFile(file) ?? (file.endsWith('.md') ? 'Prompt.' : undefined);

      const target = finding(overrides);

      await runFix(context, 'round-1', [target]);

      expect(asked[0]).toMatch(/^repaired-/);
      expect(target.outcome).toBe(outcome);
    }
  );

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
