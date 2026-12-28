// gaia-line-limit: exempt until this file is split
/** The one review of an audit run: when it is posted, what replaces its body, and what becomes of earlier runs' reviews. */
import {describe, expect, test} from 'vitest';
import {DEFERRED_START, SUMMARY_MARKER} from '../../residue/leftovers.js';
import {FINDINGS_START} from '../comment.js';
import {threadsFile} from '../finding-threads-store.js';
import {PLAIN_MARKER, RUN_MARKER} from '../finding-threads-text.js';
import {call} from './comment-fixtures.js';
import {
  FIX,
  raise,
  settleFixed,
  threadsWorld,
} from './finding-threads-world.js';

const OTHER_PROBLEM = 'The header is read twice.';
const FINAL = `${SUMMARY_MARKER}\nthe verdict`;

const pendingReview = {body: 'my draft', id: 1, isPending: true};

type World = ReturnType<typeof threadsWorld>;

const bodies = ({github}: World): string[] =>
  github.reviews.map(({body}) => body);

describe('a finding on a line of the diff', () => {
  test('is shown before the first fix, in a body marked not final that no tool takes for a summary', async () => {
    const world = threadsWorld();
    const run = world.nextRun(
      {
        findings: [
          raise({
            failureScenario: 'A cart of two rows is short.',
            summary: 'The total skips the last row. Fix: loop to the end.',
          }),
          raise({line: 51, summary: 'Outside the diff.'}),
          raise({
            file: 'src/b.ts',
            isFlaggedSecurity: true,
            summary: 'The token is logged.',
          }),
        ],
      },
      [
        call('Brief', 1, {kind: 'brief', model: 'haiku'}),
        call('Review', 1, {model: 'opus'}),
      ]
    );

    await run.sync();

    const [body = ''] = bodies(world);

    expect(body.startsWith(RUN_MARKER)).toBe(true);
    expect(body).toContain('not final');
    expect(body).toContain('found 2 findings with Opus.');
    expect(body).toContain('Security findings, not shown: 1.');
    expect(body).toContain('A cart of two rows is short.');
    expect(body).toContain('Outside the diff.');
    expect(body).not.toContain('token');
    expect(body).not.toMatch(/running|fixes what|comes in/);

    for (const tag of [
      SUMMARY_MARKER,
      DEFERRED_START,
      FINDINGS_START,
      'gaia-audit-leftovers',
    ]) {
      expect(body).not.toContain(tag);
    }
  });

  test('stays in the one review, whose body the summary replaces, and one found while fixing gets no line comment', async () => {
    const world = threadsWorld();
    const raised = raise();
    const run = world.nextRun({findings: [raised]});

    await run.sync();
    settleFixed(run.state, raised);
    run.state.findings.push(raise({line: 9, summary: OTHER_PROBLEM}));
    await run.sync();
    run.end();
    run.end('the verdict, with the steps');

    expect(
      bodies(world).filter((body) => !body.startsWith(PLAIN_MARKER))
    ).toEqual([`${SUMMARY_MARKER}\nthe verdict, with the steps`]);
    expect(world.github.threads).toHaveLength(1);
    expect(world.github.comments).toEqual([]);
  });

  test('gets no second line comment when an earlier run’s thread holds it, and the review is still posted early', async () => {
    const world = threadsWorld();

    await world.nextRun({findings: [raise()]}).sync();
    await world.nextRun({findings: [raise()]}).sync();

    expect(world.github.reviews).toHaveLength(2);
    expect(bodies(world)[1]).toContain('The total skips the last row.');
    expect(world.github.threads).toHaveLength(1);
  });
});

test('with no finding on a line, the review is posted once, at the end', async () => {
  const world = threadsWorld();
  const run = world.nextRun({findings: [raise({line: 51})]});

  await run.sync();

  expect(world.github.calls).toEqual([]);

  run.end();

  expect(bodies(world)).toEqual([FINAL]);
  expect(world.github.threads).toEqual([]);
});

test('a finding first raised after a fix is in the summary alone', async () => {
  const world = threadsWorld();
  const outside = raise({line: 51});
  const run = world.nextRun({findings: [outside]});

  await run.sync();
  settleFixed(run.state, outside);
  run.state.findings.push(raise({summary: OTHER_PROBLEM}));
  await run.sync();

  expect(world.github.calls).toEqual([]);

  run.end();

  expect(bodies(world)).toEqual([FINAL]);
  expect(world.github.threads).toEqual([]);
});

test('a run whose threads were never looked at posts its findings’ line comments with the summary', () => {
  const world = threadsWorld();

  world.nextRun({findings: [raise()]}).end();

  expect(bodies(world)).toEqual([FINAL]);
  expect(world.github.threads).toHaveLength(1);
});

describe('when the early post fails', () => {
  test('the review is posted at the end with the line comments of what was found by then, and they are answered', async () => {
    const world = threadsWorld();
    const raised = raise();
    const run = world.nextRun({findings: [raised]});

    world.github.refused.add('post');
    await run.sync();
    world.github.refused.clear();
    settleFixed(run.state, raised);
    run.state.findings.push(raise({line: 9, summary: OTHER_PROBLEM}));
    await run.sync();

    expect(world.failures()).toEqual(['post a review']);
    expect(world.github.reviews).toEqual([]);

    run.end();
    await run.close();

    expect(world.shown()).toEqual([
      {
        isResolved: true,
        texts: [expect.any(String), `Fixed in ${FIX}.`],
      },
    ]);
    expect(bodies(world)[0]).toBe(FINAL);
  });

  test('one withheld still leaves its line comments to the review posted at the end', async () => {
    const world = threadsWorld();
    const raised = raise();
    const run = world.nextRun({findings: [raised]});
    const {run: answer} = world.effects;

    world.effects.run = (command, args, options) =>
      args.some((argument) => argument.endsWith('machine-local-ref-lib.sh')) ?
        {exitCode: 1, stderr: 'killed', stdout: ''}
      : answer(command, args, options);
    await run.sync();
    world.effects.run = answer;
    settleFixed(run.state, raised);
    run.end();

    expect(bodies(world)).toEqual([FINAL]);
    expect(world.github.threads).toHaveLength(1);
  });

  test('a finding marked security since gets no line comment', async () => {
    const world = threadsWorld();
    const raised = raise();
    const run = world.nextRun({findings: [raised]});

    world.github.refused.add('post');
    await run.sync();
    world.github.refused.clear();
    raised.isFlaggedSecurity = true;
    run.end();

    expect(bodies(world)).toEqual([FINAL]);
    expect(world.github.threads).toEqual([]);
  });

  test('one that landed without an answer is found and edited, never posted twice', async () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]});

    world.github.refused.add('answer');
    await run.sync();
    world.github.refused.clear();
    // Anyone can copy the run's marker.
    world.github.reviews.unshift({
      body: bodies(world)[0] ?? '',
      id: 2,
      isOthers: true,
      isPending: false,
    });
    run.end();

    expect(bodies(world).slice(1)).toEqual([FINAL]);
    expect(world.github.threads).toHaveLength(1);
  });

  test('the summary fails while GitHub cannot say whether it landed', async () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]});

    world.github.refused.add('answer').add('bodies');
    await run.sync();

    expect(() => {
      run.end();
    }).toThrow('looking for the audit review failed');
    expect(world.github.reviews).toHaveLength(1);
  });
});

describe('a post refused at the end', () => {
  test('for a line comment goes out without them', () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]});

    world.github.outside.add('src/a.ts:4');
    run.end();

    expect(bodies(world)).toEqual([FINAL]);
    expect(world.github.threads).toEqual([]);
    expect(
      world.effects.files.get(threadsFile({mainRoot: '/main', pr: 12}))
    ).toContain('"threads": []');
  });

  test('for the person’s own pending review goes out as one comment, and that review is left alone', async () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]});

    world.github.reviews.push({...pendingReview});
    await run.sync();
    run.end();
    run.end('the verdict, with the steps');

    expect(world.github.comments.map(({body}) => body)).toEqual([
      `${SUMMARY_MARKER}\nthe verdict, with the steps`,
    ]);
    expect(world.github.reviews).toEqual([pendingReview]);
  });

  test('for any other reason fails', () => {
    const world = threadsWorld();

    world.github.refused.add('post');

    expect(() => {
      world.nextRun().end();
    }).toThrow('posting the audit summary failed');
  });
});

test('a review posted early is edited in place beside the person’s own pending review', async () => {
  const world = threadsWorld();
  const run = world.nextRun({findings: [raise()]});

  await run.sync();
  world.github.reviews.push({...pendingReview});
  run.end();

  expect(bodies(world)).toEqual([FINAL, 'my draft']);
  expect(world.github.comments).toEqual([]);
});

test('an edit GitHub refuses at the end fails, since the summary is what tools read', async () => {
  const world = threadsWorld();
  const run = world.nextRun({findings: [raise()]});

  await run.sync();
  world.github.refused.add('edit');

  expect(() => {
    run.end();
  }).toThrow('posting the audit summary failed');
});

test('an interrupted run posts its summary and opens no thread', () => {
  const world = threadsWorld();

  world.nextRun({findings: [raise()]}).end('no verdict', true);

  expect(bodies(world)).toEqual([`${SUMMARY_MARKER}\nno verdict`]);
  expect(world.github.threads).toEqual([]);
});

test('a summary is posted without threads while the local file cannot be read', () => {
  const world = threadsWorld();

  world.effects.files.set(threadsFile({mainRoot: '/main', pr: 12}), '{');
  world.nextRun({findings: [raise()]}).end();

  expect(bodies(world)).toEqual([FINAL]);
  expect(world.github.threads).toEqual([]);
});

const collapsed = ({github}: World): string[] =>
  [...github.reviews, ...github.comments]
    .filter(({isMinimized}) => isMinimized)
    .map(({body}) => body);

describe('earlier runs', () => {
  test('are collapsed once a run posts, less replies, a person’s and its own', async () => {
    const world = threadsWorld();
    const raised = raise();
    const first = world.nextRun({findings: [raised]});

    await first.sync();
    settleFixed(first.state, raised);
    await first.sync();
    first.end();

    expect(collapsed(world)).toEqual([]);

    world.github.comments.push(
      {body: `${SUMMARY_MARKER}\nbefore reviews`, id: 1},
      {body: `${SUMMARY_MARKER}\nforged`, id: 2, isOthers: true},
      {body: 'a person’s', id: 3}
    );
    // A run that was killed left its first body.
    await world
      .nextRun({findings: [raise({line: 9, summary: OTHER_PROBLEM})]})
      .sync();

    expect(collapsed(world)).toEqual([
      FINAL,
      `${SUMMARY_MARKER}\nbefore reviews`,
    ]);

    world.nextRun().end('the third');

    expect(collapsed(world)).toEqual([
      FINAL,
      expect.stringContaining(RUN_MARKER),
      `${SUMMARY_MARKER}\nbefore reviews`,
    ]);
    // One already collapsed is left as it is.
    expect(
      world.github.calls.filter((name) => name === 'collapse')
    ).toHaveLength(3);
  });

  test('by another trusted author are collapsed too', () => {
    const world = threadsWorld();

    world.github.comments.push({
      authorAssociation: 'MEMBER',
      body: `${SUMMARY_MARKER}\nanother maintainer’s`,
      id: 1,
      isOthers: true,
    });
    world.nextRun().end();

    expect(collapsed(world)).toEqual([
      `${SUMMARY_MARKER}\nanother maintainer’s`,
    ]);
  });

  test.for([
    {authorAssociation: 'NONE', isCollapsed: true, isOthers: false},
    {authorAssociation: 'OWNER', isCollapsed: true, isOthers: true},
    {authorAssociation: 'MEMBER', isCollapsed: true, isOthers: true},
    {authorAssociation: 'COLLABORATOR', isCollapsed: true, isOthers: true},
    {authorAssociation: 'CONTRIBUTOR', isCollapsed: false, isOthers: true},
    {
      authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
      isCollapsed: false,
      isOthers: true,
    },
    {authorAssociation: 'FIRST_TIMER', isCollapsed: false, isOthers: true},
    {authorAssociation: 'MANNEQUIN', isCollapsed: false, isOthers: true},
    {authorAssociation: 'NONE', isCollapsed: false, isOthers: true},
  ])(
    'are collapsed only for this account or a trusted author: $authorAssociation, somebody else $isOthers, collapsed $isCollapsed',
    ({authorAssociation, isCollapsed, isOthers}) => {
      const world = threadsWorld();
      const written = {authorAssociation, isOthers};
      const summaryReview = `${SUMMARY_MARKER}\na summary review`;
      const runReview = `${RUN_MARKER}other -->\na run's first body`;
      const summaryComment = `${SUMMARY_MARKER}\na summary comment`;

      world.github.reviews.push(
        {...written, body: summaryReview, id: 1, isPending: false},
        {...written, body: runReview, id: 2, isPending: false}
      );
      world.github.comments.push({...written, body: summaryComment, id: 3});
      world.nextRun().end();

      expect(collapsed(world)).toEqual(
        isCollapsed ? [summaryReview, runReview, summaryComment] : []
      );
      expect(
        world.github.calls.filter((name) => name === 'collapse')
      ).toHaveLength(isCollapsed ? 3 : 0);
    }
  );

  test('a refused collapse is logged, and the next run makes it good', () => {
    const world = threadsWorld();

    world.nextRun().end('the first');
    world.github.refused.add('collapse');
    world.nextRun().end('the second');

    expect(world.failures()).toEqual(['collapse an earlier review']);
    expect(collapsed(world)).toEqual([]);

    world.github.refused.clear();
    world.nextRun().end('the third');

    expect(collapsed(world)).toEqual([
      `${SUMMARY_MARKER}\nthe first`,
      `${SUMMARY_MARKER}\nthe second`,
    ]);
  });
});
