/** The link from a finding's row in the audit's review to its line comment. */
import {describe, expect, test} from 'vitest';
import {SUMMARY_MARKER} from '../../residue/leftovers.js';
import type {CommentOf} from '../row-links.js';
import type {Finding} from '../state.js';
import {raise, threadsWorld} from './finding-threads-world.js';

const OTHER_PROBLEM = 'The header is read twice.';
const FINAL = `${SUMMARY_MARKER}\nthe verdict`;

type World = ReturnType<typeof threadsWorld>;

const bodies = ({github}: World): string[] =>
  github.reviews.map(({body}) => body);

// The link the summary's row of `raised` would take.
const linkOf =
  ({file, line = 0, summary}: Finding) =>
  (commentOf: CommentOf): string =>
    `comment ${commentOf({file, lines: [line], summary})}`;

// The address of a thread's opening comment in the GitHub of the tests.
const commentId = (world: World, index = 0): number =>
  Number(world.github.threads[index]?.id.slice(1)) + 1000;

describe('a row', () => {
  const LINK = '[Line comment](https://github.com/o/r/pull/12#discussion_r';

  test('links to its line comment, in the early body and in the summary', async () => {
    const world = threadsWorld();
    const raised = raise();
    const same = raise({line: 9});
    const run = world.nextRun({
      findings: [raised, same, raise({line: 51, summary: OTHER_PROBLEM})],
    });

    await run.sync();

    const [body = ''] = bodies(world);

    expect(body.split(LINK)).toHaveLength(3);
    expect(body).toContain(`${LINK}${commentId(world)})`);
    expect(body).toContain(`${LINK}${commentId(world, 1)})`);

    run.end(linkOf(same));

    expect(bodies(world)[0]).toContain(`comment ${commentId(world, 1)}`);
  });

  test('links to the comment a post at the end opened', () => {
    const world = threadsWorld();
    const raised = raise();

    world.nextRun({findings: [raised]}).end(linkOf(raised));

    expect(bodies(world)[0]).toContain(`comment ${commentId(world)}`);
  });

  test.each([
    [
      'throws',
      (): never => {
        throw new Error('over the size limit');
      },
    ],
    ['is withheld', () => undefined],
  ])(
    'has no link, and the posted summary stands, when the render that adds it %s',
    (_kind, relink) => {
      const world = threadsWorld();
      let renders = 0;

      world.nextRun({findings: [raise()]}).end(() => {
        renders += 1;

        if (renders === 1) return 'the verdict';

        relink();

        return undefined;
      });

      expect(bodies(world)).toEqual([FINAL]);
      expect(world.failures()).toEqual(['link the line comments']);
    }
  );

  test.each([
    ['lands', 'the verdict', false],
    ['is withheld too', undefined, true],
  ])(
    'reports whether the pull request holds a withheld summary when the link edit after a withheld post %s',
    (_kind, relinked, isWithheld) => {
      let renders = 0;
      const run = threadsWorld().nextRun({findings: [raise()]});

      expect(
        run.end(() => {
          renders += 1;

          return renders === 1 ? undefined : relinked;
        })
      ).toBe(isWithheld);
    }
  );

  test('keeps its link when the thread no finding holds has moved off its line', async () => {
    const world = threadsWorld();

    await world.nextRun({findings: [raise()]}).sync();
    await world.nextRun({findings: [raise({line: 9})]}).sync();
    world.nextRun({findings: []}).end(linkOf(raise()));

    expect(bodies(world).at(-1)).toContain(`comment ${commentId(world)}`);
  });

  test('gets no link to the comment of the same words on another line', async () => {
    const world = threadsWorld();
    const outside = raise({line: 51});
    const run = world.nextRun({findings: [raise(), outside]});

    await run.sync();
    run.end(linkOf(outside));

    expect(bodies(world)[0]).toContain('comment undefined');
  });

  test('of a weak test links to the comment that names the test', async () => {
    const world = threadsWorld();
    const weak = raise({summary: 'Weak test: adds two rows'});

    weak.testName = 'adds two rows';

    const run = world.nextRun({findings: [weak]});

    await run.sync();
    run.end(
      (commentOf) =>
        `comment ${commentOf({
          file: weak.file,
          lines: [1],
          summary: 'adds two rows: it asserts nothing',
          testName: weak.testName,
        })}`
    );

    expect(bodies(world)[0]).toContain(`comment ${commentId(world)}`);
  });

  test('of a weak test an earlier run raised still links to that comment', async () => {
    const world = threadsWorld();
    const weak = raise({summary: 'Weak test: adds two rows'});

    weak.testName = 'adds two rows';

    await world.nextRun({findings: [weak]}).sync();
    world.nextRun({findings: []}).end(
      (commentOf) =>
        `comment ${commentOf({
          file: weak.file,
          lines: [1],
          summary: 'adds two rows: it asserts nothing',
          testName: weak.testName,
        })}`
    );

    expect(bodies(world).at(-1)).toContain(`comment ${commentId(world)}`);
  });

  test('of a finding an earlier run raised links to its first comment', async () => {
    const world = threadsWorld();

    await world.nextRun({findings: [raise()]}).sync();
    await world.nextRun({findings: [raise()]}).sync();

    expect(bodies(world)[1]).toContain(`${LINK}${commentId(world)})`);
  });

  test('has no link when GitHub refuses the edit, and the summary still follows', async () => {
    const world = threadsWorld();
    const run = world.nextRun({findings: [raise()]});

    world.github.refused.add('edit');
    await run.sync();
    world.github.refused.clear();

    expect(world.failures()).toEqual(['link the line comments']);
    expect(bodies(world)[0]).not.toContain(LINK);

    run.end();

    expect(bodies(world)).toEqual([FINAL]);
  });
});
