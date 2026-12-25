/** The tree a read-only call, and its second try, are held to. */
import {expect, test} from 'vitest';
import {callInSession} from '../session-call.js';
import type {AuditSession} from '../session.js';
import {snapshotTree} from '../tree-check.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects, modelContext, ok} from './fake-effects.js';

const keepTimer = (): void => {};

const REVIEW = {
  kind: 'review',
  label: 'Fix review',
  prompt: 'review it',
  shape: 'readOnly',
  step: 'review-1',
} as const;

const sessionFor = (effects: FakeEffects): AuditSession =>
  ({
    isInterrupted: false,
    isStopped: false,
    model: modelContext(effects),
    pendingCalls: new Set(),
    stage: () => {},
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
