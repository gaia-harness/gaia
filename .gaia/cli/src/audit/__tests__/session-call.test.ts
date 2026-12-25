/** A read-only call's second try is held to the tree its first one started on. */
import {expect, test} from 'vitest';
import {callInSession} from '../session-call.js';
import type {AuditSession} from '../session.js';
import {fakeEffects, modelContext, ok} from './fake-effects.js';

const keepTimer = (): void => {};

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

  const session = {
    isInterrupted: false,
    isStopped: false,
    model: modelContext(effects),
    pendingCalls: new Set(),
    stage: () => {},
  } as unknown as AuditSession;

  await expect(
    callInSession(session, {
      kind: 'review',
      label: 'Fix review',
      prompt: 'review it',
      shape: 'readOnly',
      step: 'review-1',
    })
  ).resolves.toMatchObject({isRetried: true, result: 'reviewed'});
});
