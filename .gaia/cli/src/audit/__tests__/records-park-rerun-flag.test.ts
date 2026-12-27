import {expect, test} from 'vitest';
import {numberStopping} from '../accept.js';
import {parkBlock, renderParkComment, rerunFlag} from '../park-comment.js';
import {finding, summary} from './comment-fixtures.js';

const findings = numberStopping([finding({id: 'F1', outcome: 'open'})]);

test.each([
  ['the full loop', {isLoopRequested: true}, ' --loop'],
  ['the specialist audit', {isSpecialistRequested: true}, ' --specialist'],
  ['the default audit', {}, ''],
  ['an audit that checks wording', {isWordingAsked: true}, ' --wording'],
  [
    'a specialist audit that checks wording',
    {isSpecialistRequested: true, isWordingAsked: true},
    ' --specialist --wording',
  ],
  [
    'a full loop that checks wording',
    {isLoopRequested: true, isWordingAsked: true},
    ' --loop --wording',
  ],
])('a park of %s reruns the same audit', (_audit, asked, flag) => {
  const command = `<main checkout>/.gaia/cli/gaia audit run --pr 7${flag} --root "$PWD"`;
  const run = rerunFlag(summary(asked));

  expect(parkBlock(7, findings, {reason: 'r', rerunFlag: run})).toContain(
    command
  );
  expect(
    renderParkComment(
      {pr: 7, time: new Date('2026-01-02T03:04:05Z')},
      {findings, head: 'abcdef1', reason: 'r', rerunFlag: run}
    )
  ).toContain(command);
});
