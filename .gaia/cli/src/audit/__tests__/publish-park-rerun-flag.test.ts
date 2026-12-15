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

test.each([
  ['the summary comment', false, 'pr-comment.md'],
  ['the park comment', true, 'park-comment.md'],
])(
  'a parked full-loop run gives its own flag in %s',
  (_where, isUnattended, file) => {
    const effects = fakeEffects({onRun: github});

    publishVerdict(
      contextFor(effects),
      summary({
        isEveryStageRun: true,
        isLoopRequested: true,
        isUnattended,
        reason: 'a confirmed Major was left open: review#1',
        stoppingFindings: [
          finding({id: 'review#1', outcome: 'open', severity: 'Major'}),
        ],
        verdict: 'parked',
      })
    );

    expect(effects.files.get(`${FOLDER}/${file}`) ?? '').toContain(COMMAND);
  }
);
