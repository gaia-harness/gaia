import {expect, test} from 'vitest';
import {diffWords} from './word-diff.js';

const marked = (parts: ReturnType<typeof diffWords>['old']): string =>
  parts.map(({isChanged, text}) => (isChanged ? `[${text}]` : text)).join('');

test.each([
  [
    'Run the tests now.',
    'Run tests now.',
    'Run [the ]tests now.',
    'Run tests now.',
  ],
  ['a b c', 'a x c', 'a [b] c', 'a [x] c'],
  ['same', 'same', 'same', 'same'],
  ['gone', '', '[gone]', ''],
  ['one\n  two', 'one two', 'one[\n  ]two', 'one[ ]two'],
])('%j to %j', (old, next, oldMarked, nextMarked) => {
  const diff = diffWords(old, next);

  expect(marked(diff.old)).toBe(oldMarked);
  expect(marked(diff.new)).toBe(nextMarked);
});
