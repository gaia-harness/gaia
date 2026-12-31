/** The threads' GitHub calls: one review for a batch, and nothing of a person's touched. */
import {expect, test} from 'vitest';
import {newAuditReview, postEarlyReview} from '../audit-review.js';
import type {ThreadsGitHub} from '../finding-threads-api.js';
import {
  readOpenedThreads,
  sendReplies,
  setResolved,
} from '../finding-threads-github.js';
import {keyedMarker, PLAIN_MARKER} from '../finding-threads-text.js';
import type {FakeEffects} from './fake-effects.js';
import {argvOf, fakeEffects} from './fake-effects.js';
import type {FakeGitHub} from './threads-github-world.js';
import {fakeGitHub} from './threads-github-world.js';

const COMMIT = 'a'.repeat(40);

const setup = (): {
  failures: string[];
  github: ThreadsGitHub;
  world: FakeGitHub;
} => {
  const world = fakeGitHub();
  const failures: string[] = [];

  return {
    failures,
    github: {
      effects: fakeEffects({onRun: world.answer}),
      onFailure: (call) => {
        failures.push(call);
      },
      pr: 12,
      root: '/tree',
    },
    world,
  };
};

const batch = {
  body: PLAIN_MARKER,
  comments: ['k1', 'k2'].map((key, index) => ({
    body: `${keyedMarker(key)}\ntext`,
    line: index + 1,
    path: 'src/a.ts',
  })),
  commit: COMMIT,
};

const post = (github: ThreadsGitHub): boolean =>
  postEarlyReview({github, pullRequest: 'PR', review: newAuditReview()}, batch);

const opened = (github: ThreadsGitHub): string[] => {
  post(github);

  return (readOpenedThreads(github, 'PR') ?? []).map(({threadId}) => threadId);
};

test('findings arrive as one review and are found again by the key they hide', () => {
  const {failures, github, world} = setup();
  post(github);

  const [first, second] = world.threads.map(({id}) => id);

  const copy = (key: string, id: string): FakeGitHub['threads'][number] => ({
    comments: [{body: keyedMarker(key), review: 1}],
    commit: COMMIT,
    id,
    isResolved: false,
    line: 1,
    path: 'src/a.ts',
  });

  // A person's later thread that quotes a key is not the audit's, wherever
  // GitHub lists it.
  world.threads.unshift(copy('k1', 'T998'));
  world.threads.push(copy('k2', 'T999'));

  expect(world.reviews).toHaveLength(1);
  expect(world.threads[1]).toMatchObject({commit: COMMIT, line: 1});
  expect(readOpenedThreads(github, 'PR')).toMatchObject([
    {key: 'k1', threadId: first},
    {key: 'k2', threadId: second},
  ]);
  expect(failures).toEqual([]);
});

test('a refused batch is one call, with no request for each comment', () => {
  const {failures, github, world} = setup();

  world.outside.add('src/a.ts:2');

  expect(post(github)).toBe(false);
  expect(world.calls).toEqual(['post']);
  expect(failures).toEqual(['post a review']);
});

test('replies arrive as one review, and only those that landed are returned', async () => {
  const {failures, github, world} = setup();
  const [first = '', second = ''] = opened(github);
  const landed = await sendReplies(github, 'PR', [
    {body: 'one', said: 'fixed', threadId: first},
    {body: 'lost', said: 'fixed', threadId: 'T0'},
    {body: 'two', said: 'refuted', threadId: second},
  ]);

  expect(landed).toEqual(new Set([first, second]));
  expect(world.reviews).toHaveLength(2);
  expect(world.reviews[1]).toMatchObject({
    // Only the replies that landed are counted.
    body: `${PLAIN_MARKER}\nReplied to 2 findings: 1 fixed, 1 not changed.`,
    isPending: false,
  });
  expect(world.threads.map(({comments}) => comments.at(-1)?.body)).toEqual([
    'one',
    'two',
  ]);
  expect(failures).toEqual(['reply']);
});

test.each(['reply', 'submit'] as const)(
  'a refused %s leaves no pending review behind',
  async (refused) => {
    const {github, world} = setup();
    const [first = ''] = opened(github);

    world.refused.add(refused);

    expect(
      await sendReplies(github, 'PR', [
        {body: 'one', said: 'fixed', threadId: first},
      ])
    ).toEqual(new Set());
    expect(world.reviews.filter(({isPending}) => isPending)).toEqual([]);
  }
);

test.each<[string, 'submit' | 'submit-answer', number]>([
  ['not taken is deleted, so nothing is held', 'submit', 0],
  ['taken stays, and its reply is held', 'submit-answer', 1],
])(
  'while GitHub cannot say what became of a review, one %s',
  async (_name, refused, heldCount) => {
    const {github, world} = setup();
    const [first = ''] = opened(github);
    const held: string[] = [];

    world.refused.add(refused).add('state');
    await sendReplies(github, 'PR', [
      {
        body: 'one',
        onUnconfirmed: (review) => {
          held.push(review);
        },
        said: 'fixed',
        threadId: first,
      },
    ]);

    expect(held).toHaveLength(heldCount);
    expect(world.reviews.filter(({isPending}) => isPending)).toEqual([]);
  }
);

test('a pending review an interrupted run left is cleared, and a person’s is not', async () => {
  const {github, world} = setup();

  world.reviews.push({body: PLAIN_MARKER, id: 1, isPending: true});

  const [first = ''] = opened(github);

  expect(first).not.toBe('');

  const draft = {body: 'my draft', id: 2, isPending: true};

  world.reviews.push(draft);

  expect(post(github)).toBe(false);
  expect(
    await sendReplies(github, 'PR', [
      {body: 'one', said: 'fixed', threadId: first},
    ])
  ).toEqual(new Set());
  expect(world.reviews).toContainEqual(draft);
});

test('a start that lost its answer leaves no pending review behind', async () => {
  const {github, world} = setup();
  const [first = ''] = opened(github);

  world.refused.add('start-answer');
  await sendReplies(github, 'PR', [
    {body: 'one', said: 'fixed', threadId: first},
  ]);

  expect(world.reviews.filter(({isPending}) => isPending)).toEqual([]);
});

test('every call to GitHub has a time limit of a minute at most', async () => {
  const {github, world} = setup();
  const effects = github.effects as FakeEffects;
  const [first = ''] = opened(github);

  await sendReplies(github, 'PR', [
    {body: 'one', said: 'fixed', threadId: first},
  ]);
  await setResolved(github, [{isResolved: true, threadId: first}]);

  // A bounded run takes its limit as the argument after its script's name.
  const limits = effects.runs
    .filter((call) => argvOf(call)[0] === 'gh')
    .map(({args, options}) => options?.timeoutSeconds ?? Number(args[3]));

  expect(limits).toHaveLength(world.calls.length);

  for (const limit of limits) {
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThanOrEqual(60);
  }
});

test('threads are resolved and reopened, and a refused one is left out', async () => {
  const {github, world} = setup();
  const [first = '', second = ''] = opened(github);

  await setResolved(github, [{isResolved: true, threadId: second}]);

  const changed = await setResolved(github, [
    {isResolved: true, threadId: first},
    {isResolved: false, threadId: second},
    {isResolved: true, threadId: 'T0'},
  ]);

  expect(changed).toEqual(new Set([first, second]));
  expect(world.threads.map(({isResolved}) => isResolved)).toEqual([
    true,
    false,
  ]);
});
