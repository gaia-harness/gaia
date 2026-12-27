/** The threads' GitHub calls: one review for a batch, and nothing of a person's touched. */
import {expect, test} from 'vitest';
import type {ThreadsGitHub} from '../finding-threads-api.js';
import {
  postReview,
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
      effects: fakeEffects({onRunAsync: world.answer}),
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

const opened = async (github: ThreadsGitHub): Promise<string[]> => {
  await postReview(github, 'PR', batch);
  const threads = await readOpenedThreads(github, 'PR');

  return (threads ?? []).map(({threadId}) => threadId);
};

test('findings arrive as one review and are found again by the key they hide', async () => {
  const {failures, github, world} = setup();
  await postReview(github, 'PR', batch);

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
  expect(await readOpenedThreads(github, 'PR')).toMatchObject([
    {key: 'k1', threadId: first},
    {key: 'k2', threadId: second},
  ]);
  expect(failures).toEqual([]);
});

test('a refused batch is one call, with no request for each comment', async () => {
  const {failures, github, world} = setup();

  world.outside.add('src/a.ts:2');

  expect(await postReview(github, 'PR', batch)).toBeUndefined();
  expect(world.calls).toEqual(['post']);
  expect(failures).toEqual(['post a review']);
});

test('replies arrive as one review, and only those that landed are returned', async () => {
  const {failures, github, world} = setup();
  const [first = '', second = ''] = await opened(github);
  const landed = await sendReplies(github, 'PR', [
    {body: 'one', threadId: first},
    {body: 'lost', threadId: 'T0'},
    {body: 'two', threadId: second},
  ]);

  expect(landed).toEqual(new Set([first, second]));
  expect(world.reviews).toHaveLength(2);
  expect(world.reviews[1]).toMatchObject({
    body: PLAIN_MARKER,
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
    const [first = ''] = await opened(github);

    world.refused.add(refused);

    expect(
      await sendReplies(github, 'PR', [{body: 'one', threadId: first}])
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
    const [first = ''] = await opened(github);
    const held: string[] = [];

    world.refused.add(refused).add('state');
    await sendReplies(github, 'PR', [
      {
        body: 'one',
        onUnconfirmed: (review) => {
          held.push(review);
        },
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

  const [first = ''] = await opened(github);

  expect(first).not.toBe('');

  const draft = {body: 'my draft', id: 2, isPending: true};

  world.reviews.push(draft);

  expect(await postReview(github, 'PR', batch)).toBeUndefined();
  expect(
    await sendReplies(github, 'PR', [{body: 'one', threadId: first}])
  ).toEqual(new Set());
  expect(world.reviews).toContainEqual(draft);
});

test('a start that lost its answer leaves no pending review behind', async () => {
  const {github, world} = setup();
  const [first = ''] = await opened(github);

  world.refused.add('start-answer');
  await sendReplies(github, 'PR', [{body: 'one', threadId: first}]);

  expect(world.reviews.filter(({isPending}) => isPending)).toEqual([]);
});

test('every call to GitHub has a time limit of a minute at most', async () => {
  const {github, world} = setup();
  const effects = github.effects as FakeEffects;
  const [first = ''] = await opened(github);

  await sendReplies(github, 'PR', [{body: 'one', threadId: first}]);
  await setResolved(github, [{isResolved: true, threadId: first}]);

  const limits = effects.runs
    .filter((call) => argvOf(call)[0] === 'gh')
    .map(({options}) => options?.timeoutSeconds);

  expect(limits).toHaveLength(world.calls.length);

  for (const limit of limits) {
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThanOrEqual(60);
  }
});

test('threads are resolved and reopened, and a refused one is left out', async () => {
  const {github, world} = setup();
  const [first = '', second = ''] = await opened(github);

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
