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
  '<main checkout>/.gaia/cli/gaia audit run --pr 12 --specialist --root "$PWD"';

const parkedSpecialist = (isUnattended: boolean) =>
  summary({
    isEveryStageRun: true,
    isSpecialistRequested: true,
    isUnattended,
    reason: 'a confirmed Major was left open: review#1',
    stoppingFindings: [
      finding({id: 'review#1', outcome: 'open', severity: 'Major'}),
    ],
    verdict: 'parked',
  });

test('a parked specialist run gives its own flag in the park comment', () => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), parkedSpecialist(true));

  expect(effects.files.get(`${FOLDER}/park-comment.md`) ?? '').toContain(
    COMMAND
  );
});

test('the park comment gives the flag for going on only once the audit has stopped the pull request', () => {
  const effects = fakeEffects({onRun: github});
  const comments = [1, 2, 3].map((run) => {
    const auditFolder = `${FOLDER}-${run}`;

    publishVerdict(
      {...contextFor(effects), auditFolder},
      parkedSpecialist(true)
    );

    return effects.files.get(`${auditFolder}/park-comment.md`) ?? '';
  });

  expect(comments.map((text) => text.includes('--after-stop'))).toEqual([
    false,
    false,
    true,
  ]);
  expect(comments[2]).toContain('audit run --pr 12 --specialist --after-stop');
  expect(comments[2]).toContain('only a person decides to add it');
});

// In a session the session asks what to do next, so the summary carries no
// rerun command to copy.
test('a parked run in a session leaves the rerun command out of the summary', () => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), parkedSpecialist(false));

  expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
    'GAIA Audit: Parked'
  );
  expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
    'audit run --pr'
  );
});
