/** What a person watching the pull request sees of its findings, from their raise to the end of a run or a later one. */
import {describe, expect, test} from 'vitest';
import {threadsFile} from '../finding-threads-store.js';
import {REASON_TAGS} from '../reason-tags.js';
import {findingOutcomes, PR_BODY_FILE} from '../state.js';
import {call} from './comment-fixtures.js';
import {
  FIX,
  raise,
  settleFixed,
  threadsWorld,
} from './finding-threads-world.js';
import type {RefusedCall} from './threads-github-world.js';

const OTHER_PROBLEM = 'The header is read twice.';
const opening = '🔴 **Major** · The total skips the last row.';

describe('opening threads', () => {
  test('findings on lines of the diff arrive as one review, and nothing else gets a thread', async () => {
    const world = threadsWorld();
    const run = world.nextRun({
      findings: [
        raise(),
        raise({file: 'src/b.ts', line: 9, summary: OTHER_PROBLEM}),
        raise({line: 51, summary: 'Outside the diff.'}),
        raise({line: undefined, summary: 'On no line.'}),
        raise({file: PR_BODY_FILE, summary: 'On the description.'}),
        raise({summary: 'In no tracked file.', trackedFile: undefined}),
      ],
    });

    await run.sync();
    await run.sync();

    expect(world.github.reviews).toHaveLength(1);
    expect(world.github.reviews[0]?.body).toContain('found 2 findings');
    expect(world.github.threads.map(({line, path}) => [path, line])).toEqual([
      ['src/a.ts', 4],
      ['src/b.ts', 9],
    ]);
    expect(world.shown()[0]).toEqual({isResolved: false, texts: [opening]});
    // A second look at the same findings asks GitHub nothing.
    expect(world.github.calls).toEqual(['post']);
  });

  test('a diff git cannot give is logged, and read again at the next look', async () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]});
    const {run: answer} = world.effects;

    world.effects.run = (command, args, options) =>
      args.includes('--unified=3') ?
        {exitCode: 128, stderr: 'bad object', stdout: ''}
      : answer(command, args, options);
    await run.sync();

    expect(world.failures()).toEqual(['read the pull request diff']);

    world.effects.run = answer;
    await run.sync();

    expect(world.github.threads).toHaveLength(1);
  });

  test('the first review names the model of each call that finds, and no other', async () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]}, [
      call('Brief', 1, {kind: 'brief', model: 'haiku'}),
      call('Review', 1, {model: 'opus'}),
      call('PR review', 1, {kind: 'pr-review', model: 'agent:pr-reviewer'}),
    ]);

    world.effects.files.set(
      '/machinery/.claude/agents/pr-reviewer.md',
      '---\nname: pr-reviewer\nmodel: fable\n---\nReview it.'
    );
    await run.sync();
    run.state.findings.push(raise({line: 9, summary: OTHER_PROBLEM}));
    await run.sync();

    const [first, second] = world.github.reviews.map(({body}) => body);

    expect(first).toContain(
      'found 1 finding on lines of this pull request with Opus and Fable and fixes'
    );
    expect(second).toContain(
      'found 1 more finding on lines of this pull request and fixes'
    );
  });

  test('a refused review is logged and not posted again in the same run, since GitHub may hold it', async () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]});

    world.github.refused.add('post');
    await run.sync();
    world.github.refused.clear();
    await run.sync();

    expect(world.github.threads).toEqual([]);
    expect(world.failures()).toEqual(['post a review']);
  });

  test('nothing is posted while the local file cannot be read, which would open second threads', async () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]});

    world.effects.files.set(threadsFile({mainRoot: '/main', pr: 12}), '{');
    await run.sync();

    expect(world.github.calls).toEqual([]);
    expect(world.failures()).toEqual(['read the local thread file']);
  });
});

describe('answering threads', () => {
  test('each settled finding is answered and resolved once, in one review for all', async () => {
    const world = threadsWorld();
    const [fixed, refuted, disputed] = [
      raise(),
      raise({line: 9, summary: OTHER_PROBLEM}),
      raise({line: 12, summary: 'The label is wrong.'}),
    ];
    const run = world.nextRun({findings: [fixed, refuted, disputed]});

    await run.sync();
    settleFixed(run.state, fixed);
    refuted.outcome = 'refuted';
    refuted.refutation = {by: 'Challenger', reason: 'it is read once'};
    disputed.outcome = 'disputed';
    disputed.refutation = {by: 'Requirements', reason: 'R1 asks for it'};
    await run.sync();
    await run.sync();

    expect(world.shown()).toEqual([
      {isResolved: true, texts: [opening, `Fixed in ${FIX}.`]},
      {
        isResolved: true,
        texts: [
          expect.any(String),
          'Not changed. Challenger: it is read once.',
        ],
      },
      {
        isResolved: true,
        texts: [expect.any(String), expect.stringContaining('R1 asks for it')],
      },
    ]);
    expect(world.github.reviews).toHaveLength(2);
  });

  test('a fix keeps its own commit when its reply goes out after a later one', async () => {
    const world = threadsWorld();
    const first = raise();
    const run = world.nextRun({findings: [first]});

    await run.sync();
    settleFixed(run.state, first);
    world.github.refused.add('start');
    await run.sync();
    world.github.refused.clear();
    run.state.fixes.push({
      after: 'c'.repeat(40),
      before: FIX,
      isCommitted: true,
      label: 'round 2',
      outcome: 'committed',
      round: 2,
    });
    await run.sync();

    expect(world.shown()[0]?.texts).toEqual([opening, `Fixed in ${FIX}.`]);
  });

  test('a finding open again after its thread was resolved reopens it', async () => {
    const world = threadsWorld();
    const raised = raise();
    const run = world.nextRun({findings: [raised]});

    await run.sync();
    settleFixed(run.state, raised);
    await run.sync();
    raised.outcome = 'open';
    await run.sync();
    await run.sync();

    expect(world.shown()).toEqual([
      {
        isResolved: false,
        texts: [opening, `Fixed in ${FIX}.`, 'The audit raised this again.'],
      },
    ]);
  });

  test('a reply GitHub took without an answer is not sent twice', async () => {
    const world = threadsWorld();
    const raised = raise();
    const run = world.nextRun({findings: [raised]});

    await run.sync();
    settleFixed(run.state, raised);
    world.github.refused.add('submit-answer');
    await run.sync();
    world.github.refused.clear();
    await run.sync();

    expect(world.shown()).toEqual([
      {isResolved: true, texts: [opening, `Fixed in ${FIX}.`]},
    ]);
  });

  test.each<[string, RefusedCall[]]>([
    ['was taken', ['submit-answer']],
    ['was not', ['submit']],
    ['was not, in a review that stays pending', ['submit', 'delete']],
  ])(
    'a reply that %s, while GitHub cannot say, is checked before it is sent again',
    async (_name, refused) => {
      const world = threadsWorld();
      const raised = raise();
      const run = world.nextRun({findings: [raised]});

      await run.sync();
      settleFixed(run.state, raised);

      for (const name of [...refused, 'state'] as const) {
        world.github.refused.add(name);
      }
      await run.sync();
      world.github.refused.clear();
      await run.sync();

      expect(world.shown()).toEqual([
        {isResolved: true, texts: [opening, `Fixed in ${FIX}.`]},
      ]);
      expect(world.github.reviews.filter(({isPending}) => isPending)).toEqual(
        []
      );
    }
  );

  test.each<[RefusedCall, string]>([
    ['start', 'start the replies'],
    ['reply', 'reply'],
    ['submit', 'submit the replies'],
    ['resolve', 'resolve or reopen'],
    ['read', 'read the threads'],
  ])(
    'a refused %s is logged, and the next look makes it good',
    async (refused, logged) => {
      const world = threadsWorld();
      const raised = raise();
      const run = world.nextRun({findings: [raised]});

      await run.sync();
      settleFixed(run.state, raised);
      world.github.refused.add(refused);
      await run.sync();

      expect(world.failures()).toContain(logged);
      expect(world.shown()[0]?.isResolved).toBe(false);

      world.github.refused.clear();
      await run.sync();

      expect(world.shown()).toEqual([
        {isResolved: true, texts: [opening, `Fixed in ${FIX}.`]},
      ]);
    }
  );
});

describe('at the end of a run', () => {
  const left = findingOutcomes.filter(
    (outcome) => !['disputed', 'fixed', 'refuted'].includes(outcome)
  );

  test.each(left)(
    'a finding left %s stays open until a clean end gives the reason',
    async (outcome) => {
      const world = threadsWorld();
      const raised = raise({
        outcome,
        ...(outcome === 'deferred' && {
          deferral: {
            by: 'driver',
            criterion: 3,
            reason: 'it needs a new table',
          },
        }),
      });
      const run = world.nextRun({findings: [raised]});

      await run.sync();

      expect(world.shown()).toEqual([{isResolved: false, texts: [opening]}]);

      await run.close({
        leftovers:
          outcome === 'deferred' ?
            []
          : [
              {
                class: `audit-${outcome}`,
                line: 4,
                path: 'src/a.ts',
                summary: raised.summary,
                tag: REASON_TAGS.outOfScope,
              },
            ],
      });

      const [thread] = world.shown();

      expect(thread?.isResolved).toBe(true);
      expect(thread?.texts.at(-1)).toMatch(
        outcome === 'deferred' ?
          /^Left in the code\. .*it needs a new table\.$/
        : `Left in the code. ${REASON_TAGS.outOfScope}.`
      );
    }
  );
});

test('text that cannot be checked for local paths is not posted', async () => {
  const world = threadsWorld();
  const run = world.nextRun({findings: [raise()]});
  const {run: answer} = world.effects;

  world.effects.run = (command, args, options) =>
    args.some((argument) => argument.endsWith('machine-local-ref-lib.sh')) ?
      {exitCode: 1, stderr: 'killed', stdout: ''}
    : answer(command, args, options);
  await run.sync();

  expect(world.github.calls).toEqual([]);

  world.effects.run = answer;
  await run.sync();

  expect(world.github.threads).toHaveLength(1);
});
