/** A Minor on the pull request's own lines outside the full loop: fixed in the run, and never a park. */
import {describe, expect, test} from 'vitest';
import {runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {isFixableMinor, unacceptedAuthored} from '../minor-rubric.js';
import {REASON_TAGS} from '../reason-tags.js';
import {fixRound} from '../run-repair.js';
import type {Finding, FlowContext} from '../state.js';
import {PROSE_SOURCE} from '../state.js';
import {treeWorld} from './fix-drop-world.js';
import type {ScriptedCall, World} from './fix-world.js';
import {
  AUDIT,
  commits,
  finding,
  fixer,
  flowContext,
  scriptedCalls,
  writer,
} from './fix-world.js';

const minorAt = (file: string, overrides: Partial<Finding> = {}): Finding =>
  finding({file, id: 'review#2', severity: 'Minor', ...overrides});

/** A context over `treeWorld` where only src/d.ts holds the pull request's own lines. */
const authoredWorld = (
  overrides: Partial<FlowContext>,
  steps: (
    world: World,
    effects: ReturnType<typeof treeWorld>['effects']
  ) => ScriptedCall[]
) => {
  const {effects, world} = treeWorld();
  const {call, specs} = scriptedCalls(steps(world, effects));
  const context = flowContext(effects, call, overrides);

  context.isUnacceptedAuthored = unacceptedAuthored(
    context,
    ({file}) => file === 'src/d.ts'
  );

  return {context, effects, specs, world};
};

const ENTRY = {disposition: 'fixed', finding_class: 'defect/review#2'};

const settledTags = (context: FlowContext): (string | undefined)[] => {
  // `settleLeftovers` reads authorship from git, whose fake diff is empty.
  const {run} = context.effects;

  context.effects.run = (command, args, options) =>
    args.includes('--unified=0') && args.includes(':(literal)src/d.ts') ?
      {exitCode: 0, stderr: '', stdout: '@@ -0,0 +1,9 @@\n'}
    : run(command, args, options);
  settleLeftovers(context);

  return context.state.leftovers.map(({tag}) => tag);
};

describe.each([
  ['attended', false],
  ['unattended', true],
])('%s, a review Minor', (_name, isUnattendedAutonomy) => {
  test("is fixed on the pull request's own lines and recorded off them", async () => {
    const {context, specs, world} = authoredWorld(
      {isUnattendedAutonomy},
      (theWorld, effects) => [
        fixer(theWorld, effects, {
          changes: ['src/d.ts'],
          entries: [{...ENTRY, changed_paths: ['src/d.ts']}],
        }),
      ]
    );
    const authored = minorAt('src/d.ts');
    const other = minorAt('src/c.ts', {id: 'review#3'});

    context.state.findings.push(authored, other);
    await runFix(context, 'review', [authored, other]);

    expect(specs).toHaveLength(1);
    expect(commits(world)).toHaveLength(1);
    expect(authored.outcome).toBe('fixed');
    expect(other.outcome).toBe('recorded');
    expect(settledTags(context)).toEqual([REASON_TAGS.outOfScope]);
  });

  test("is fixed when an audit's own fix broke it, though a security mark holds an ordinary one back", async () => {
    const {context} = authoredWorld(
      {isUnattendedAutonomy},
      (theWorld, effects) => [
        fixer(theWorld, effects, {
          changes: ['src/c.ts'],
          entries: [{...ENTRY, changed_paths: ['src/c.ts']}],
        }),
      ]
    );
    const broken = minorAt('src/c.ts', {
      admittedAs: 'fix-break',
      isSecurity: true,
    });

    context.state.findings.push(broken);
    await runFix(context, 'fix-review', [broken]);

    expect(broken.outcome).toBe('fixed');
  });

  test('whose fix exceeds its scope budget commits nothing, never parks and needs its own issue', async () => {
    const {context, world} = authoredWorld(
      {isUnattendedAutonomy},
      (theWorld, effects) => [
        fixer(theWorld, effects, {
          changes: ['src/d.ts', 'src/c.ts'],
          entries: [{...ENTRY, changed_paths: ['src/d.ts', 'src/c.ts']}],
        }),
      ]
    );
    const minor = minorAt('src/d.ts');

    context.state.findings.push(minor);
    await runFix(context, 'review', [minor]);

    expect(commits(world)).toHaveLength(0);
    expect(minor.outcome).toBe('scope-exceeded');
    expect(settledTags(context)).toEqual([REASON_TAGS.outOfScope]);
  });
});

test('a Minor whose fix the gate abandons is recorded as needing another audit run', async () => {
  const {context, world} = authoredWorld({}, (theWorld, effects) => {
    theWorld.commitExit = 1;

    return [
      fixer(theWorld, effects, {
        changes: ['src/d.ts'],
        entries: [{...ENTRY, changed_paths: ['src/d.ts']}],
      }),
    ];
  });
  const minor = minorAt('src/d.ts');

  context.state.findings.push(minor);
  await runFix(context, 'review', [minor]);

  expect(world.changed).toEqual([]);
  expect(settledTags(context)).toEqual([REASON_TAGS.anotherRun]);
  expect(minor.outcome).toBe('recorded');
});

const APPROVED_LINE = 'The wording a person approved.';

/** Approves a line that only src/d.ts holds at HEAD. */
const approveLine = (context: FlowContext): void => {
  const {effects} = context;
  const {run} = effects;

  const approvedFile = '/audit/approved.md';

  context.approvedFile = approvedFile;
  effects.writeFile(approvedFile, `${APPROVED_LINE}\n`);

  // HEAD holds the line until a fix takes it out of src/d.ts.
  effects.run = (command, args, options) => {
    const isGrep = command === 'git' && args.includes('grep');

    return isGrep || args.includes('HEAD:src/d.ts') ?
        {
          exitCode: 0,
          stderr: '',
          stdout: isGrep ? 'HEAD:src/d.ts\0' : `${APPROVED_LINE}\n`,
        }
      : run(command, args, options);
  };
  effects.writeFile('/tree/src/d.ts', `${APPROVED_LINE}\n`);
};

// What a fix may not do without a person, and the repository in which the
// fixer below does it.
const humanOnlyChecks = [
  ['approved wording', approveLine, /maintainer-approved wording/],
  [
    "the audit's machinery",
    ({effects}: FlowContext, world: World): void => {
      const {run} = effects;

      effects.run = (command, args, options) =>
        args.includes('--porcelain') ?
          {
            exitCode: 0,
            stderr: '',
            stdout: world.changed.map((file) => ` M ${file}\0`).join(''),
          }
        : run(command, args, options);
    },
    /no specialist audit was offered/,
  ],
] as const;

describe.each(humanOnlyChecks)(
  "a Minor's fix that would change %s, beside a Major",
  (name, arrange) => {
    const isMachinery = name !== 'approved wording';
    const file = isMachinery ? '.gaia/audit/prompts/review.md' : 'src/d.ts';

    const round = () => {
      const {effects, world} = treeWorld();
      const resets: string[][] = [];
      const {call} = scriptedCalls([
        (spec) => {
          effects.files.set('/tree/src/d.ts', 'export const reworded = 4;\n');

          return fixer(world, effects, {
            changes: [file],
            entries: [{...ENTRY, changed_paths: [file]}],
          })(spec);
        },
        (spec) => {
          effects.files.set('/tree/src/d.ts', `${APPROVED_LINE}\n`);
          world.changed = [];

          return fixer(world, effects)(spec);
        },
      ]);
      const context = flowContext(effects, call);
      const major = finding();
      const minor = minorAt(file);

      context.isUnacceptedAuthored = () => true;
      arrange(context, world);

      const {run} = effects;

      effects.run = (command, args, options) => {
        if (args.includes('--hard')) resets.push([world.head, ...args]);

        return run(command, args, options);
      };
      context.state.findings.push(major, minor);

      return {context, major, minor, resets, world};
    };

    test.each([
      ['the default flow', undefined],
      [
        'the full loop',
        {isAuthored: () => true, isUnacceptedAuthored: () => true},
      ],
    ])(
      'is taken back, and the Major is fixed alone, in %s',
      async (_flow, loop) => {
        const {context, major, minor, resets, world} = round();

        context.loop = loop;
        await fixRound(
          {
            context,
            heldOut: [],
            steps: {checkDirection: async () => {}, runFix},
          },
          'review',
          [major, minor]
        );

        expect(major.outcome).toBe('fixed');
        expect(commits(world)).toHaveLength(1);
        expect(context.state.fixes.map(({isCommitted}) => isCommitted)).toEqual(
          [false, true]
        );
        expect(resets.map((args) => [args[0], args.at(-1)])).toEqual([
          ['head-1', 'HEAD'],
        ]);
        expect(minor.outcome).toBe('open');
        expect(minor.notes.join('\n')).toMatch(/^fix 1 failed: /m);
      }
    );
  }
);

test("a Minors' fix whose own red security test shares the Minor's file is still reset, not parked, on approved wording", async () => {
  const testFile = 'apps/web/app/routes/x.test.ts';
  const {effects, world} = treeWorld({securityRuns: [1, 1]});

  const fix: ScriptedCall = (spec) => {
    effects.files.set('/tree/src/d.ts', 'export const reworded = 4;\n');

    return fixer(world, effects, {
      behaviors: [{behavior: 'only owners read', kind: 'access'}],
      changes: ['src/d.ts'],
      entries: [{...ENTRY, changed_paths: ['src/d.ts']}],
    })(spec);
  };
  const {call} = scriptedCalls([
    fix,
    writer(world, effects, {file: testFile, status: 'written'}),
    fix,
  ]);
  const context = flowContext(effects, call, {
    isUnacceptedAuthored: () => true,
  });
  const minor = minorAt(testFile, {summary: 'src/d.ts lets a stranger read'});

  effects.files.set('/tree/apps/web/package.json', '{}');
  approveLine(context);
  context.state.findings.push(minor);

  await runFix(context, 'review', [minor]);

  expect(minor.isSecurity).toBe(true);
  expect(world.securityRuns).toEqual([]);
  expect(minor.notes.join('\n')).toMatch(/approved wording/);
});

test('a Major whose own fix changes approved wording parks once the round ran again without its Minor', async () => {
  const {effects, world} = treeWorld();

  const rewords: ScriptedCall = (spec) => {
    effects.files.set('/tree/src/d.ts', 'export const reworded = 4;\n');

    return fixer(world, effects, {
      changes: ['src/d.ts'],
      entries: [{...ENTRY, changed_paths: ['src/d.ts']}],
    })(spec);
  };
  const {call, specs} = scriptedCalls([rewords, rewords]);
  const context = flowContext(effects, call, {
    isUnacceptedAuthored: () => true,
  });

  approveLine(context);

  await expect(
    runFix(context, 'ci', [
      finding({file: 'src/d.ts'}),
      minorAt('src/d.ts', {id: 'review#2'}),
    ])
  ).rejects.toThrow('a fix would change maintainer-approved wording');
  expect(specs).toHaveLength(2);
});

test('the fixer is handed why an earlier one declined an authored Minor', async () => {
  const {context, effects} = authoredWorld({}, (world, theEffects) => [
    fixer(world, theEffects),
  ]);

  await runFix(context, 'review', [
    minorAt('src/d.ts', {notes: ['cannot_fix: needs a schema change']}),
  ]);

  expect(effects.files.get(`${AUDIT}/fix-1/dispositions.json`)).toContain(
    'cannot_fix: needs a schema change'
  );
});

test('the fixer is handed the stated design choices', async () => {
  const {context, specs} = authoredWorld(
    {designChoicesFile: '/audit/design-choices.md'},
    (world, effects) => [fixer(world, effects)]
  );

  await runFix(context, 'review', [finding()]);

  expect(specs[0]?.prompt).toContain(
    'states design choices in /audit/design-choices.md ('
  );
});

describe('isFixableMinor', () => {
  test.each([
    ['a review Minor', {}, true],
    ['a Major', {severity: 'Major'}, false],
    ['a security Minor', {isSecurity: true}, false],
    ['a prose-check Minor', {source: PROSE_SOURCE}, false],
    ['a Minor off the own lines', {file: 'src/old.ts'}, false],
    ['a Minor a person accepted', {summary: 'kept as is'}, false],
  ] as const)('%s: %s', (_name, overrides, expected) => {
    const context = flowContext(treeWorld().effects, async () => {
      throw new Error('no model call expected');
    });

    context.state.everyAccept = [
      {
        finding: {...minorAt('src/d.ts'), number: 1, summary: 'kept as is'},
        reason: 'by design',
      },
    ];
    context.isUnacceptedAuthored = unacceptedAuthored(
      context,
      ({file}) => file === 'src/d.ts'
    );

    expect(isFixableMinor(context, minorAt('src/d.ts', overrides))).toBe(
      expected
    );
  });
});
