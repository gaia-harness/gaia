import {describe, expect, test} from 'vitest';
import type {FlowContext} from '../state.js';
import {ok} from './fake-effects.js';
import {judge, ruled} from './judge-fixtures.js';

// Two tracked files share the basename b.ts.
const twoFilesNamedB = (context: FlowContext): void => {
  const inner = context.effects.run;

  context.effects.run = (command, args, options) =>
    args.includes('ls-files') ?
      ok('src/b.ts\0lib/b.ts\0')
    : inner(command, args, options);
};

describe('judgeFinding on a refute citing a file by its basename', () => {
  test('a refute citing a file by its basename stands when one tracked file has that name', async () => {
    const {ruling} = await judge(
      ruled('refute', {
        evidence: 'guard at src/b.ts:40',
        reasoning: 'The guard at b.ts:40 rejects it. More detail.',
      })
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'refute'});
  });

  test('a refute citing a basename two tracked files share stands when its evidence names one of them in full', async () => {
    const {ruling} = await judge(
      ruled('refute', {
        evidence: 'guard at src/b.ts:40',
        reasoning: 'The guard at b.ts:40 rejects it. More detail.',
      }),
      twoFilesNamedB
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'refute'});
  });

  test('a refute whose evidence cites a shared basename stands when its reasoning names one of them in full', async () => {
    const {ruling} = await judge(
      ruled('refute', {
        evidence: 'guard at b.ts:40',
        reasoning: 'The guard at src/b.ts:40 rejects it. More detail.',
      }),
      twoFilesNamedB
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'refute'});
  });

  test('a refute citing a basename two tracked files share reads as park when nothing names one in full', async () => {
    const {ruling} = await judge(
      ruled('refute', {
        evidence: 'guard at b.ts:40',
        reasoning: 'The guard at b.ts:40 rejects it. More detail.',
      }),
      twoFilesNamedB
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'park'});
  });

  test('a refute citing a basename reads as park when its evidence names that name only by an untracked path', async () => {
    const {ruling} = await judge(
      ruled('refute', {
        evidence: 'guard at b.ts:40, as in lib/b.ts:40',
        reasoning: 'The guard rejects it.',
      })
    );

    expect(ruling).toMatchObject({asked: 'refute', decision: 'park'});
  });
});
