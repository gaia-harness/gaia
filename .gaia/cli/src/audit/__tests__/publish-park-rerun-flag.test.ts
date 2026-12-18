import {expect, test} from 'vitest';
import {publishVerdict} from '../publish.js';
import {finding} from './comment-fixtures.js';
import type {RunCall} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

const github = (call: RunCall): ReturnType<typeof ok> | undefined => {
  if (isGh(call, 'repo', 'view')) return ok('o/r\n');

  if (isGh(call, 'pr', 'view')) return ok(`${HEAD}\n`);

  return undefined;
};

const COMMAND =
  '<main checkout>/.gaia/cli/gaia audit run --pr 12 --loop --root "$PWD"';

const parkedLoop = (isUnattended: boolean) =>
  summary({
    isEveryStageRun: true,
    isLoopRequested: true,
    isUnattended,
    reason: 'a confirmed Major was left open: review#1',
    stoppingFindings: [
      finding({id: 'review#1', outcome: 'open', severity: 'Major'}),
    ],
    verdict: 'parked',
  });

test('a parked full-loop run gives its own flag in the park comment', () => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), parkedLoop(true));

  expect(effects.files.get(`${FOLDER}/park-comment.md`) ?? '').toContain(
    COMMAND
  );
});

// In a session the session asks what to do next, so the comment carries no
// rerun command to copy.
test('a parked run in a session leaves the rerun command out of the summary comment', () => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), parkedLoop(false));

  expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
    'GAIA Audit: Parked'
  );
  expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
    'audit run --pr'
  );
});
