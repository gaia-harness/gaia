import {describe, expect, test} from 'vitest';
import type {FlowContext} from '../state.js';
import type {FakeEffects} from './fake-effects.js';
import {ok} from './fake-effects.js';
import {finding, judge, ruled} from './judge-fixtures.js';

type HeadEntry = {content: string; mode: string; type: string};

// Overrides what HEAD holds at `path_`, ahead of the shared 50-line files.
const withHeadEntry = (
  context: FlowContext,
  path_: string,
  entry: HeadEntry
): void => {
  const inner = context.effects.run;

  context.effects.run = (command, args, options) => {
    if (command === 'git' && args.includes('ls-tree')) {
      return args.at(-1) === path_ ?
          ok(`${entry.mode} ${entry.type} abc\t${path_}\n`)
        : inner(command, args, options);
    }

    if (command === 'git' && args.includes('cat-file')) {
      return args.at(-1) === `HEAD:${path_}` ?
          ok(entry.content)
        : inner(command, args, options);
    }

    return inner(command, args, options);
  };
};

describe('judgeFinding on a protected-path Major', () => {
  const protectedMajor = finding({file: '.claude/hooks/guard.sh'});
  const cases: {
    entry?: {content: string; mode: string; path: string; type: string};
    evidence: string;
    name: string;
    reasoning: string;
  }[] = [
    {
      entry: {content: '', mode: '040000', path: 'src/dir', type: 'tree'},
      evidence: 'guard at src/dir:3',
      name: 'a directory',
      reasoning: 'The guard at src/dir:3 rejects it.',
    },
    {
      entry: {
        content: 'target.ts',
        mode: '120000',
        path: 'src/link.ts',
        type: 'blob',
      },
      evidence: 'guard at src/link.ts:1',
      name: 'a symlink',
      reasoning: 'The guard at src/link.ts:1 rejects it.',
    },
    {
      entry: {content: '', mode: '100644', path: 'src/empty.ts', type: 'blob'},
      evidence: 'guard at src/empty.ts:1',
      name: 'an empty file',
      reasoning: 'The guard at src/empty.ts:1 rejects it.',
    },
    {
      evidence: 'guard at src/missing.ts:3',
      name: 'a file absent at HEAD',
      reasoning: 'The guard at src/missing.ts:3 rejects it.',
    },
    {
      evidence: 'guard at src/b.ts:51',
      name: 'a line past the end of the file',
      reasoning: 'The guard at src/b.ts:51 rejects it.',
    },
    {
      evidence: 'guard at src/b.ts:40',
      name: 'a citation after the first sentence the comment shows',
      reasoning:
        'That path is unreachable. The guard at src/b.ts:40 rejects it.',
    },
  ];

  test.each(cases)(
    'a refute citing $name reads as park',
    async ({entry, evidence, reasoning}) => {
      const {ruling} = await judge(
        ruled('refute', {evidence, reasoning}),
        (context) => {
          if (entry) {
            withHeadEntry(context, entry.path, entry);
          }
        },
        protectedMajor
      );

      expect(ruling).toMatchObject({asked: 'refute', decision: 'park'});
    }
  );
});

describe('judgeFinding', () => {
  test('makes one read-only Opus call with the finding, fixes, challenger, reviews and brief', async () => {
    const {specs} = await judge(ruled('park'), (context) => {
      context.state.fixes.push(
        {
          after: 'b2',
          before: 'b1',
          isCommitted: true,
          label: 'fix-1',
          outcome: 'committed',
          round: 1,
        },
        {
          after: 'b2',
          before: 'b2',
          isCommitted: false,
          label: 'fix-2',
          outcome: 'abandoned',
          round: 2,
        }
      );
      context.state.findings.push(
        finding({
          id: 'fix-review-1#1',
          source: 'fix-review-1',
          summary: 'new leak',
        }),
        finding({
          id: 'judge-redirect-F1-fix-review#1',
          source: 'judge-redirect-F1-fix-review',
          summary: 'redirected',
        }),
        finding({id: 'review-1#9', summary: 'round one only'})
      );
    });
    const [spec] = specs;

    expect(specs).toHaveLength(1);
    expect(spec).toMatchObject({
      kind: 'judge',
      model: 'opus',
      shape: 'readOnly',
      step: 'judge-review-1-1',
    });
    expect(spec?.jsonSchema).toMatchObject({
      properties: {decision: {enum: ['park', 'redirect', 'refute']}},
    });
    expect(spec?.prompt).toContain('standing after fix review 2');
    expect(spec?.prompt).toContain('"failure_scenario": "a null reaches it"');
    expect(spec?.prompt).toContain('b1..b2 (fix-1)');
    expect(spec?.prompt).not.toContain('fix-2');
    expect(spec?.prompt).toContain('STANDS: no guard');
    expect(spec?.prompt).toContain('new leak');
    expect(spec?.prompt).toContain('redirected');
    expect(spec?.prompt).not.toContain('round one only');
    expect(spec?.prompt).toContain('/run/audit/t/brief.md');
  });

  test('says none committed when no fix landed', async () => {
    const {specs} = await judge(ruled('park'));

    expect(specs[0]?.prompt).toContain('none committed');
  });

  test('refute with a file:line stands and is recorded', async () => {
    const {context, ruling} = await judge(
      ruled('refute', {evidence: 'guard at src/b.ts:40'})
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'refute'});
    expect(context.state.rulings.map((entry) => entry.text)).toEqual([
      'Judge on review-1#1 (src/a.ts:12): refute (asked refute). because',
    ]);
  });

  test('at the bound, a finding the challenger found in conflict still needs a file:line to refute', async () => {
    const conflicted = finding({
      challenger: 'requirement-conflict',
      challengerText: 'REQUIREMENT-CONFLICT: R1 vs R2',
    });
    const cited = await judge(
      ruled('refute', {evidence: 'guard at src/b.ts:40'}),
      () => {},
      conflicted
    );
    const quoted = await judge(
      ruled('refute', {evidence: 'R3: when R1 and R2 disagree, R2 wins'}),
      (context) => {
        (context.effects as FakeEffects).files.set(
          context.briefFile,
          '- R3 (pr body): when R1 and R2 disagree, R2 wins\n'
        );
      },
      {...conflicted}
    );

    expect(cited.ruling.decision).toBe('refute');
    expect(quoted.ruling.decision).toBe('park');
    expect(cited.specs[0]?.prompt).toContain('standing after fix review 2');
  });

  test('refute citing a file with no extension stands', async () => {
    const {context, ruling} = await judge(
      ruled('refute', {evidence: 'guard at Makefile:12'})
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'refute'});
    expect(context.state.rulings).toHaveLength(1);
  });

  test('refute without a file:line reads as park', async () => {
    const {context, ruling} = await judge(
      ruled('refute', {evidence: 'it is guarded somewhere'})
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'park'});
    expect(context.state.rulings[0]?.text).toContain(': park (asked refute).');
  });

  test('redirect with an approach stands; without one it reads as park', async () => {
    const kept = await judge(
      ruled('redirect', {approach: 'validate in the parser'})
    );
    const empty = await judge(ruled('redirect', {approach: '  '}));

    expect(kept.ruling).toMatchObject({
      approach: 'validate in the parser',
      decision: 'redirect',
    });
    expect(empty.ruling).toMatchObject({asked: 'redirect', decision: 'park'});
  });

  test('park stands', async () => {
    const {ruling} = await judge(ruled('park'));

    expect(ruling).toMatchObject({asked: 'park', decision: 'park'});
  });

  test('an unknown decision or unparseable output reads as park', async () => {
    const unknown = await judge(ruled('accept'));
    const garbled = await judge({result: 'I think it is fine.'});

    expect(unknown.ruling).toMatchObject({asked: 'accept', decision: 'park'});
    expect(garbled.ruling).toMatchObject({asked: 'none', decision: 'park'});
  });

  test('reads the ruling from the text when structured output is missing', async () => {
    const {ruling} = await judge({
      result:
        'Ruling: {"decision": "refute", "evidence": "test at src/a.test.ts:8", "reasoning": "covered"}',
    });

    expect(ruling).toMatchObject({decision: 'refute', reasoning: 'covered'});
  });

  test('cuts the reasoning in the ruling line', async () => {
    const {context} = await judge(ruled('park', {reasoning: 'x'.repeat(900)}));

    expect(context.state.rulings[0]?.text).toMatch(/\(asked park\)\. x{600}$/);
  });

  test('a call that failed parks and publishes none of its partial output', async () => {
    const {context, ruling} = await judge({
      ...ruled('redirect', {
        approach: 'validate in the parser',
        evidence: 'partial evidence at src/b.ts:4',
        reasoning: 'partial reasoning',
      }),
      isOk: false,
    });

    expect(ruling).toEqual({
      approach: '',
      asked: 'none',
      decision: 'park',
      evidence: '',
      reasoning: 'the judge call failed',
    });
    expect(context.state.rulings[0]?.text).toBe(
      'Judge on review-1#1 (src/a.ts:12): park (asked none). the judge call failed'
    );
  });

  test('a rate limit interrupts', async () => {
    await expect(
      judge({isOk: false, isRateLimited: true})
    ).rejects.toMatchObject({verdict: 'interrupted'});
  });
});
