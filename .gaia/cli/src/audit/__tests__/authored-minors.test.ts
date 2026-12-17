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

/** Approves a line that only src/d.ts holds at HEAD. */
const approveLine = (context: FlowContext): void => {
  const approved = 'The wording a person approved.';
  const {effects} = context;
  const {run} = effects;

  const approvedFile = '/audit/approved.md';

  context.approvedFile = approvedFile;
  effects.writeFile(approvedFile, `${approved}\n`);

  // HEAD holds the line until the Minors' fix takes it out of src/d.ts.
  effects.run = (command, args, options) => {
    const isGrep = command === 'git' && args.includes('grep');

    return isGrep || args.includes('HEAD:src/d.ts') ?
        {
          exitCode: 0,
          stderr: '',
          stdout: isGrep ? 'HEAD:src/d.ts\0' : `${approved}\n`,
        }
      : run(command, args, options);
  };
  effects.writeFile('/tree/src/d.ts', `${approved}\n`);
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
  "a Minors' fix that would change %s",
  (name, arrange, reason) => {
    const isMachinery = name !== 'approved wording';
    const file = isMachinery ? '.gaia/audit/prompts/review.md' : 'src/d.ts';

    const round = () => {
      const {effects, world} = treeWorld();
      const resets: string[][] = [];
      const {call} = scriptedCalls([
        fixer(world, effects),
        (spec) => {
          effects.files.set('/tree/src/d.ts', 'export const reworded = 4;\n');

          return fixer(world, effects, {
            changes: [file],
            entries: [{...ENTRY, changed_paths: [file]}],
          })(spec);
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

    test('is reset and recorded with the reason, and the Major fix before it stays committed', async () => {
      const {context, major, minor, resets, world} = round();

      await fixRound(
        {context, heldOut: [], steps: {checkDirection: async () => {}, runFix}},
        'review',
        [major, minor]
      );

      expect(major.outcome).toBe('fixed');
      expect(commits(world)).toHaveLength(1);
      expect(context.state.fixes.map(({isCommitted}) => isCommitted)).toEqual([
        true,
        false,
      ]);
      // Reset to the Major fix's own commit, never past it.
      expect(resets.map((args) => [args[0], args.at(-1)])).toEqual([
        ['head-2', 'HEAD'],
      ]);
      expect(minor.notes.join('\n')).toMatch(/^fix 2 failed: /m);

      settleLeftovers(context);
      expect(minor.outcome).toBe('recorded');
    });

    test('still parks in the full loop', async () => {
      const {context, major, minor} = round();

      context.loop = {isAuthored: () => true, isUnacceptedAuthored: () => true};

      await expect(
        fixRound(
          {
            context,
            heldOut: [],
            steps: {checkDirection: async () => {}, runFix},
          },
          'review',
          [major, minor]
        )
      ).rejects.toThrow(reason);
    });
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

test.each([
  ['takes its own fix', undefined, ['review', 'review-minors']],
  [
    'shares one fix in the full loop',
    {isAuthored: () => true, isUnacceptedAuthored: () => true},
    ['review'],
  ],
])(
  'an authored Minor beside an open prose-check finding %s',
  async (_name, loop, expected) => {
    const labels: string[] = [];
    const context = flowContext(
      treeWorld().effects,
      async () => {
        throw new Error('no model call expected');
      },
      {isUnacceptedAuthored: () => true, loop}
    );

    await fixRound(
      {
        context,
        heldOut: [],
        steps: {
          checkDirection: async () => {},
          runFix: async (_context, label) => {
            labels.push(label);

            return {after: 'c', before: 'c', heldOut: [], isCommitted: false};
          },
        },
      },
      'review',
      [
        minorAt('a.md', {id: 'prose-check#1', source: PROSE_SOURCE}),
        minorAt('src/d.ts'),
      ]
    );

    expect(labels).toEqual(expected);
  }
);

test('a fix of a Major and an authored Minor together still parks on approved wording', async () => {
  const {effects, world} = treeWorld();
  const {call} = scriptedCalls([
    (spec) => {
      effects.files.set('/tree/src/d.ts', 'export const reworded = 4;\n');

      return fixer(world, effects, {
        changes: ['src/d.ts'],
        entries: [{...ENTRY, changed_paths: ['src/d.ts']}],
      })(spec);
    },
  ]);
  const context = flowContext(effects, call, {
    isUnacceptedAuthored: () => true,
  });

  approveLine(context);

  await expect(
    runFix(context, 'ci', [finding(), minorAt('src/d.ts')])
  ).rejects.toThrow('a fix would change maintainer-approved wording');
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
