/** The tree a read-only call, and its second try, are held to, and an interrupt while a call waits out a rate limit. */
import {expect, test} from 'vitest';
import {callInSession} from '../session-call.js';
import {runUntilSignal} from '../session.js';
import type {AuditSession} from '../session.js';
import {snapshotTree} from '../tree-check.js';
import type {FakeEffects} from './fake-effects.js';
import {
  fakeEffects,
  flushMacrotask,
  modelContext,
  ok,
  pendingChild,
} from './fake-effects.js';

const keepTimer = (): void => {};

const REVIEW = {
  kind: 'review',
  label: 'Fix review',
  prompt: 'review it',
  shape: 'readOnly',
  step: 'review-1',
} as const;

const noop = (): void => {};

const sessionFor = (effects: FakeEffects): AuditSession =>
  ({
    isInterrupted: false,
    isStopped: false,
    model: modelContext(effects),
    pendingCalls: new Set(),
    stage: () => {},
    startStep: () => noop,
  }) as unknown as AuditSession;

test('a file a step beside the call made, and then removed, does not fail the second try', async () => {
  let isFileThere = false;
  const effects = fakeEffects({
    onRun: ({args}) =>
      args.includes('--porcelain') ?
        ok(isFileThere ? '?? of-the-suite\n' : '')
      : undefined,
    onSpawn: (spec, fake) => {
      const isFirst = fake.spawned.length === 1;

      fake.files.set(
        spec.stdoutFile,
        JSON.stringify(
          isFirst ?
            {api_error_status: 429, is_error: true, type: 'result'}
          : {result: 'reviewed', type: 'result'}
        )
      );
      isFileThere = false;

      return {
        exited: Promise.resolve({code: isFirst ? 1 : 0, signal: null}),
        pid: 500,
      };
    },
  });

  // The wait for the limit, during which the suite writes its file.
  effects.setTimer = (ms, callback) => {
    if (ms === 5000) {
      isFileThere = true;
      queueMicrotask(callback);
    }

    return keepTimer;
  };

  await expect(
    callInSession(sessionFor(effects), REVIEW)
  ).resolves.toMatchObject({isRetried: true, result: 'reviewed'});
});

test('a file the suite beside the call made before it started, and then removed, does not fail the call', async () => {
  let isFileThere = false;
  const effects = fakeEffects({
    onRun: ({args}) =>
      args.includes('--porcelain') ?
        ok(isFileThere ? '?? of-the-suite\n' : '')
      : undefined,
    onSpawn: (spec, fake) => {
      fake.files.set(
        spec.stdoutFile,
        JSON.stringify({result: 'reviewed', type: 'result'})
      );
      isFileThere = false;

      return {exited: Promise.resolve({code: 0, signal: null}), pid: 500};
    },
  });
  const session = sessionFor(effects);
  const treeBefore = snapshotTree(effects, session.model.root);

  isFileThere = true;

  const result = await callInSession(session, {
    ...REVIEW,
    beside: {settled: Promise.resolve(), treeBefore},
  });

  expect(result.result).toBe('reviewed');
  expect(result.isRetried).toBeUndefined();
});

test('a call that found another call’s file is tried again only once that call has settled', async () => {
  let untracked: string[] = [];
  const first = pendingChild(500);
  const effects = fakeEffects({
    onRun: ({args, command}) => {
      if (command === 'mv') untracked = [];

      if (args.includes('--porcelain')) {
        return ok(untracked.map((file) => `?? ${file}\n`).join(''));
      }

      return args.includes('ls-files') ?
          ok(untracked.map((file) => `${file}\0`).join(''))
        : undefined;
    },
    onSpawn: (spec, fake) => {
      fake.files.set(
        spec.stdoutFile,
        JSON.stringify({result: 'reviewed', type: 'result'})
      );

      if (fake.spawned.length === 1) {
        untracked = ['one'];

        return first;
      }

      return {exited: Promise.resolve({code: 0, signal: null}), pid: 501};
    },
  });
  const session = sessionFor(effects);
  const shared = {
    ...REVIEW,
    treeBefore: snapshotTree(effects, session.model.root),
  };
  const writing = callInSession(session, shared);
  const reading = callInSession(session, {...shared, step: 'review-2'});

  await flushMacrotask();

  expect(effects.spawned).toHaveLength(2);

  untracked = ['two'];
  first.finish(0);

  await expect(Promise.all([writing, reading])).resolves.toMatchObject([
    {isRetried: true, result: 'reviewed'},
    {isRetried: true, result: 'reviewed'},
  ]);
});

test('an interrupt during a rate-limit wait lets the flow clean up before the run goes on', async () => {
  const effects = fakeEffects({
    onSpawn: (spec, fake) => {
      fake.files.set(
        spec.stdoutFile,
        JSON.stringify({
          api_error_status: 429,
          is_error: true,
          type: 'result',
        })
      );

      return {exited: Promise.resolve({code: 1, signal: null}), pid: 500};
    },
  });
  const session = {...sessionFor(effects), effects};
  const done: string[] = [];
  const seenAtEnd = runUntilSignal(session, async () => {
    try {
      await callInSession(session, REVIEW);
    } finally {
      done.push('cleanup');
    }
  }).then(
    () => [...done],
    () => [...done]
  );

  await flushMacrotask();
  effects.raise('SIGTERM');
  await flushMacrotask();
  effects.advance(5000);

  await expect(seenAtEnd).resolves.toEqual(['cleanup']);
});
