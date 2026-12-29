import {describe, expect, test} from 'vitest';
import {write} from './gate-manifest-repo.js';
import {
  broken,
  fixesOf,
  ownFixRun,
  parkedOn,
  RED,
  SOURCE,
} from './own-fix-world.js';

describe("the default audit's own fix and CI", () => {
  test('names the red check when the CI fix leaves its finding open', async () => {
    const run = ownFixRun({
      ci: [RED],
      findings: [],
      leaves: {ci: {outcome: 'open'}},
      reviews: [[]],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/CI red: check x fails/)
    );
  });

  test("repairs a break in the CI fix that is the audit's first commit while CI is still red", async () => {
    const run = ownFixRun({
      ci: [RED, RED],
      findings: [],
      reviews: [[broken()], []],
    });

    await run.run();

    expect(fixesOf(run)).toEqual([
      'fix ci ci#1',
      'fix fix-review own-fix-review-1#1,ci#1',
    ]);
  });

  test('one fix takes the break and what CI found, and is reviewed', async () => {
    const run = ownFixRun({ci: [RED], reviews: [[broken()], []]});

    await run.run();

    expect(run.log).toEqual([
      'fix review first-review#1',
      'worthiness',
      'ci',
      'fix fix-review own-fix-review-1#1,ci#1',
      'worthiness',
      'ci',
    ]);
    expect(run.specs).toHaveLength(2);
  });

  test('the one repair takes a CI failure the CI fix left open', async () => {
    const run = ownFixRun({
      ci: [RED],
      findings: [],
      leaves: {ci: {outcome: 'open'}},
      reviews: [[broken()], []],
    });

    await run.run();

    expect(fixesOf(run)).toEqual([
      'fix ci ci#1',
      'fix fix-review own-fix-review-1#1,ci#1',
    ]);
    expect(run.log.at(-1)).toBe('ci');
  });

  test.each(['default', 'light'] as const)(
    'fixes a red CI after both reviews are spent, on the %s route',
    async (route) => {
      const run = ownFixRun({
        ci: route === 'default' ? [{kind: 'green'}, RED] : [RED],
        reviews: [[broken()], [], []],
        route,
      });

      await run.run();

      expect(fixesOf(run)).toHaveLength(3);
      expect(fixesOf(run).at(-1)).toBe('fix ci ci#1');
      // The light route reviews a CI fix in a scripted step, not a model call.
      expect(run.specs).toHaveLength(route === 'default' ? 3 : 2);
    }
  );

  test('parks on a check still red after two fixes, the one that also took a break counted', async () => {
    const run = ownFixRun({
      ci: [RED, RED, RED],
      reviews: [[broken()], [], []],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/CI red: check x fails/)
    );
    expect(fixesOf(run)).toEqual([
      'fix review first-review#1',
      'fix fix-review own-fix-review-1#1,ci#1',
      'fix ci ci#1',
    ]);
  });

  test('parks on a break the review of a CI fix finds once both reviews are spent', async () => {
    const run = ownFixRun({
      ci: [{kind: 'green'}, RED],
      reviews: [[broken()], [], [broken({summary: 'the first row is gone'})]],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/still broken: .*own-fix-review-3#1/)
    );
    expect(fixesOf(run)).toHaveLength(3);
  });

  test('repairs a break found beside a CI wait that parks', async () => {
    const run = ownFixRun({
      ci: [{kind: 'parks'}, {kind: 'parks'}],
      reviews: [[broken()], []],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/required checks fail on the base too/)
    );
    expect(fixesOf(run)).toHaveLength(2);
  });

  test('names a break no review is left to repair beside a CI wait that parks', async () => {
    const run = ownFixRun({
      ci: [{kind: 'green'}, {kind: 'parks'}],
      reviews: [[broken()], [broken({summary: 'the first row is gone'})]],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(
        /still broken: .*own-fix-review-2#1; required checks fail on the base too/
      )
    );
  });

  test("reviews a CI fix that is the audit's first commit, and repairs what it broke", async () => {
    const run = ownFixRun({
      ci: [RED],
      findings: [],
      reviews: [[broken()], []],
    });

    await run.run();

    expect(fixesOf(run)).toEqual([
      'fix ci ci#1',
      'fix fix-review own-fix-review-1#1',
    ]);
    expect(run.log.at(-1)).toBe('ci');
  });

  test("reviews the final check's repair", async () => {
    const run = ownFixRun({
      findings: [],
      gateRepair: (world) => {
        write(world.root, SOURCE, 'const a = 5;\n');
      },
      reviews: [[]],
    });

    await run.run();

    expect(run.specs).toHaveLength(1);
  });

  test('a run that will park skips the CI wait and still reviews its fix', async () => {
    const run = ownFixRun({
      findings: [{severity: 'Major'}],
      leaves: {review: {outcome: 'open'}},
      reviews: [[]],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/confirmed Major was left open/)
    );
    expect(run.log).not.toContain('ci');
    expect(run.specs).toHaveLength(1);
  });
});
