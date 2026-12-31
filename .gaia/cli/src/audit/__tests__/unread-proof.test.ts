import {afterAll, beforeAll, expect, test} from 'vitest';
import {whyUnread} from '../unread-proof.js';
import {APP, COMMENTED, effects, exemptWorld, PAGE} from './exempt-world.js';
import type {ExemptWorld} from './exempt-world.js';

let world: ExemptWorld;

beforeAll(() => {
  world = exemptWorld();
});

afterAll(() => {
  world.remove();
});

/** The answer for a branch whose one commit gives the app page `text`. */
const whyFor = (text: string, isClassNameCode: boolean) => {
  world.startOver();
  world.put(APP, text);

  const head = world.commit();

  return whyUnread(
    {
      // A tree, as the follow-up check compares with one no commit names.
      before: world.git('rev-parse', `${world.base}^{tree}`),
      effects,
      head,
      root: world.root,
    },
    [APP],
    {
      isClassNameCode,
      withLists: () => {
        throw new Error('no page needs the lists');
      },
    }
  );
};

test('a changed comment is proven against a tree', () => {
  expect(whyFor(COMMENTED, true)).toBeUndefined();
});

test('a changed class name is code only where the caller says so', () => {
  const renamed = PAGE.replace('"a"', '"b"');

  expect(whyFor(renamed, false)).toBeUndefined();
  expect(whyFor(renamed, true)).toBe(`${APP} changes more than comments`);
});
