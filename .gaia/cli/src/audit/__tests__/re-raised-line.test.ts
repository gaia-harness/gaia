/** A tried Minor raised again after a commit touched its file: the line is followed through the hunks. */
import {expect, test} from 'vitest';
import {dropReRaised, foldTriedMinors} from '../re-raised-minors.js';
import type {Finding} from '../state.js';
import {raisedAgain} from './accepted-park-world.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';

const tried: Finding = {
  ...raisedAgain(),
  id: 'review#2',
  line: 5,
  outcome: 'scope-exceeded',
  raisedAt: 'a'.repeat(40),
};

const raise = (line: number): Finding => ({
  ...raisedAgain(),
  line,
  raisedAt: 'b'.repeat(40),
});

// `undefined` hunks: git cannot read the diff.
const contextOver = (hunks: string | undefined, isLoop = false) =>
  flowContext(
    fakeEffects({
      onRun: ({args}) => {
        if (args.includes('--quiet')) return fail('', 1);
        if (!args.includes('-U0')) return ok('');

        return hunks === undefined ? fail() : ok(hunks);
      },
    }),
    async () => {
      throw new Error('no model call');
    },
    isLoop ?
      {loop: {isAuthored: () => true, isUnacceptedAuthored: () => true}}
    : {}
  );

test.each<[string, string | undefined, number, number]>([
  ['folds at the line a hunk above moved it to', '@@ -2,0 +3,2 @@', 7, 0],
  ['is kept at its old number, now another line', '@@ -2,0 +3,2 @@', 5, 1],
  ['folds when the only hunk is below', '@@ -9 +9,3 @@', 5, 0],
  ['is kept when a hunk rewrote its line', '@@ -5 +5 @@', 5, 1],
  ['is kept when a hunk removed its line', '@@ -4,3 +3,0 @@', 5, 1],
  ['is kept when the diff cannot be read', undefined, 5, 1],
])('a raise %s', (_name, hunks, line, kept) => {
  const context = contextOver(hunks);
  const raised = raise(line);

  context.state.findings.push(tried, raised);

  expect(foldTriedMinors(context, [raised])).toHaveLength(kept);
  expect(context.state.findings).toHaveLength(kept + 1);
});

test('the full loop keeps a raise apart once the file changed', () => {
  const context = contextOver('@@ -9 +9,3 @@', true);
  const carried: Finding = {...tried, outcome: 'open'};
  const raised = raise(5);

  context.state.findings.push(carried, raised);

  expect(dropReRaised(context, [raised], [carried])(raised)).toBe(true);
});
