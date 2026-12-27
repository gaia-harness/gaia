/** A tried Minor raised again after a commit touched its file, or with no line on either: followed through the hunks, or folded, outside the full loop only. */
import {expect, test} from 'vitest';
import {renderComment} from '../comment.js';
import {settleLeftovers} from '../leftover-settle.js';
import {dropReRaised, foldTriedMinors} from '../re-raised-minors.js';
import {recheckFindings} from '../review-scope.js';
import type {Finding} from '../state.js';
import {raisedAgain} from './accepted-park-world.js';
import {summary} from './comment-fixtures.js';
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
        if (!args.includes('--unified=0')) return ok('');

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

  context.state.findings.push({...tried, notes: []}, raised);

  expect(foldTriedMinors(context, [raised])).toHaveLength(kept);
  expect(context.state.findings).toHaveLength(kept + 1);
});

test('the kept entry’s row, debt key and record use the line the raise cites', () => {
  const context = contextOver('@@ -2,0 +3,2 @@');
  const kept: Finding = {...tried, notes: []};
  const raised = raise(7);

  context.state.findings.push(kept, raised);
  foldTriedMinors(context, [raised]);
  settleLeftovers(context);

  const {findings, leftovers} = context.state;
  const comment = renderComment(
    summary({findings, leftovers, verdict: 'clean'})
  );

  expect(comment).toContain('`src/own.ts:7`');
  expect(comment).toContain('path=src/own.ts line=7');
  expect(comment).not.toContain('line=5');
  expect(recheckFindings(findings)).toMatchObject([
    {
      id: 'review#2',
      line: 7,
      outcome: 'scope-exceeded',
      raised_at: raised.raisedAt,
    },
  ]);
});

test('the kept entry takes the files the raise lists for its fix', () => {
  const context = contextOver('@@ -9 +9,3 @@');
  const raised = {...raise(5), fixFiles: ['src/b.ts']};

  context.state.findings.push({...tried, notes: []}, raised);
  foldTriedMinors(context, [raised]);

  expect(context.state.findings).toMatchObject([
    {fixFiles: ['src/b.ts'], id: 'review#2'},
  ]);
});

test('the full loop keeps a raise apart once the file changed', () => {
  const context = contextOver('@@ -9 +9,3 @@', true);
  const carried: Finding = {...tried, outcome: 'open'};
  const raised = raise(5);

  context.state.findings.push(carried, raised);

  expect(dropReRaised(context, [raised], [carried])(raised)).toBe(true);
});

// A tried Minor and its raise, neither citing a line.
const lineless = (isLoop: boolean) => {
  const context = contextOver('', isLoop);
  const earlier: Finding = {...tried, notes: []};
  const raised = raise(5);

  delete earlier.line;
  delete raised.line;
  context.state.findings.push(earlier, raised);

  return {context, earlier, raised};
};

test('a raise of a tried Minor with no line folds outside the full loop', () => {
  const {context, raised} = lineless(false);

  expect(foldTriedMinors(context, [raised])).toEqual([]);
});

test('a raise that states nothing is kept beside a tried Minor that states nothing', () => {
  const {context, earlier, raised} = lineless(false);

  earlier.summary = '';
  raised.summary = '';

  expect(foldTriedMinors(context, [raised])).toEqual([raised]);
});

test('the full loop keeps a raise of a Minor with no line apart', () => {
  const {context, earlier, raised} = lineless(true);
  const carried: Finding = {...earlier, outcome: 'open'};

  expect(dropReRaised(context, [raised], [carried])(raised)).toBe(true);
});
