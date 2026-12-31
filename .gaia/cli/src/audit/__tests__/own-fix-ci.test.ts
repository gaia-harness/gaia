// gaia-line-limit: exempt until this file is split
import {describe, expect, test} from 'vitest';
import {runDefaultFlow} from '../default-flow.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {finding} from './fix-world.js';
import {write} from './gate-manifest-repo.js';
import {
  broken,
  fixesOf,
  ownFixRun,
  parkedOn,
  RED,
  reported,
  SOURCE,
} from './own-fix-world.js';
import type {ScriptedCi} from './run-harness.js';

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

  test("parks at once when the CI fix on the pull request's own head commits nothing", async () => {
    const run = ownFixRun({
      ci: [RED, RED],
      edits: [undefined],
      findings: [],
      leaves: {ci: {outcome: 'recorded'}},
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/CI red: check x fails/)
    );
    expect(fixesOf(run)).toEqual(['fix ci ci#1']);
  });

  test('names the break and the red check when the repair of both commits nothing', async () => {
    const run = ownFixRun({
      ci: [RED],
      edits: [
        (world) => {
          write(world.root, SOURCE, 'const a = 2;\n');
        },
        undefined,
      ],
      leaves: {'fix-review': {outcome: 'open'}},
      reviews: [[broken({severity: 'Major'})]],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/still broken: .*own-fix-review-1#1; CI red: check x fails/)
    );
    expect(
      fixesOf(run).filter((line) => line.startsWith('fix fix-review '))
    ).toHaveLength(1);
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
      expect(run.specs).toHaveLength(3);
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
      reviews: [
        [broken()],
        [],
        [broken({severity: 'Major', summary: 'the first row is gone'})],
      ],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/still broken: .*own-fix-review-3#1/)
    );
    expect(fixesOf(run)).toHaveLength(3);
  });

  test('names the check still red beside a break the last review finds', async () => {
    const run = ownFixRun({
      ci: [{kind: 'green'}, RED, RED],
      reviews: [
        [broken()],
        [],
        [broken({severity: 'Major', summary: 'the first row is gone'})],
      ],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/still broken: .*own-fix-review-3#1; CI red: check x fails/)
    );
  });

  test('gives the second CI fix a CI finding the review of the first reopened', async () => {
    const run = ownFixRun({
      ci: [
        {kind: 'green'},
        RED,
        {
          findings: [{id: 'ci#2', summary: 'check x still fails'}],
          kind: 'new-failures',
        },
      ],
      reviews: [
        [broken()],
        [],
        [
          reported({
            // The file the scripted CI finding names, so this re-reports it.
            file: 'src/a.ts',
            id: 'ci#1',
            severity: 'Critical',
            summary: 'check x is not repaired',
            worked_before: false,
          }),
        ],
        [],
      ],
    });

    await run.run();

    expect(fixesOf(run).at(-1)).toBe('fix ci ci#1,ci#2');
  });

  test('starts no CI fix once the last review has reopened a Major, and names the red check', async () => {
    const run = ownFixRun({
      ci: [{kind: 'green'}, RED],
      findings: [{severity: 'Major'}],
      reviews: [
        [broken()],
        [
          reported({
            id: 'first-review#1',
            severity: 'Major',
            summary: 'still wrong',
            worked_before: false,
          }),
        ],
      ],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/confirmed Major was left open: .*; CI red: check x fails/)
    );
    expect(fixesOf(run)).toHaveLength(2);
  });

  test('parks at once on the light route when the CI fix commits nothing', async () => {
    const run = ownFixRun({
      ci: [RED, RED],
      edits: [undefined],
      findings: [],
      route: 'light',
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/CI red: check x fails/)
    );
    // With no finding, the review's fix round is handed nothing to repair.
    expect(fixesOf(run)).toEqual(['fix review ', 'fix ci ci#1']);
  });

  test('gives a reopened CI finding its second fix by redirect on the light route', async () => {
    const red: ScriptedCi = {
      findings: [{severity: 'Critical', summary: 'check x fails'}],
      kind: 'new-failures',
    };
    const run = ownFixRun({
      ci: [red],
      judge: {'ci#1': {decision: 'redirect'}},
      leaves: {ci: {outcome: 'open'}},
      reviews: [[], [], []],
      route: 'light',
    });

    await run.run();

    expect(fixesOf(run).slice(1)).toEqual([
      'fix ci ci#1',
      'fix judge-redirect-ci-1 ci#1',
    ]);
  });

  // The check passes on the head the review reopened its finding on.
  test('does not park on an uncommitted repair of a CI finding whose check passed', async () => {
    const run = ownFixRun({
      ci: [RED],
      edits: [
        (world) => {
          write(world.root, SOURCE, 'const a = 2;\n');
        },
        undefined,
      ],
      findings: [],
      leaves: {'fix-review': {outcome: 'recorded'}},
      reviews: [
        [
          reported({
            file: 'src/a.ts',
            id: 'ci#1',
            severity: 'Critical',
            summary: 'check x is not repaired',
            worked_before: false,
          }),
        ],
      ],
    });

    await run.run();

    expect(fixesOf(run)).toEqual(['fix ci ci#1', 'fix fix-review ci#1']);
  });

  test('names the check that is red, not the reopened one, when the repair commits nothing', async () => {
    const run = ownFixRun({
      ci: [
        RED,
        {
          findings: [{id: 'ci#2', summary: 'check y fails'}],
          kind: 'new-failures',
        },
      ],
      edits: [
        (world) => {
          write(world.root, SOURCE, 'const a = 2;\n');
        },
        undefined,
      ],
      findings: [],
      leaves: {'fix-review': {outcome: 'open'}},
      reviews: [
        [
          reported({
            file: 'src/a.ts',
            id: 'ci#1',
            severity: 'Critical',
            summary: 'check x is not repaired',
            worked_before: false,
          }),
        ],
      ],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/^CI red: check y fails$/)
    );
    expect(fixesOf(run).at(-1)).toBe('fix fix-review ci#1,ci#2');
  });

  test('offers the protected CI finding when its fix commits nothing', async () => {
    const run = ownFixRun({
      ci: [
        {
          findings: [{severity: 'Critical', summary: 'check x fails'}],
          kind: 'new-failures',
        },
      ],
      edits: [undefined],
      findings: [],
      leaves: {ci: {outcome: 'protected'}},
    });

    await expect(run.run()).rejects.toMatchObject({
      ...parkedOn(/only fix edits a protected path; CI red: check x fails/),
      stopping: [expect.objectContaining({id: 'ci#1'})],
    });
  });

  test('checks the merge base before parking on an uncommitted CI fix', async () => {
    const {context, log, steps} = defaultHarness({});
    const red = finding({id: 'ci#1', source: 'ci', summary: 'check x fails'});

    await expect(
      runDefaultFlow(context, {
        ...steps,
        recordPreexisting: async (_context, findings) => {
          log.push('preexisting');

          return [...findings];
        },
        runFix: async (_context, label) => {
          log.push(`fix ${label}`);

          return {
            after: 'head-1',
            before: 'head-1',
            heldOut: [],
            isCommitted: false,
          };
        },
        waitForCi: async () => {
          context.state.findings.push(red);

          return {findings: [red], kind: 'new-failures'};
        },
      })
    ).rejects.toMatchObject(parkedOn(/CI red: check x fails/));
    expect(log.slice(log.indexOf('fix ci'))).toContain('preexisting');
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
      reviews: [
        [broken()],
        [broken({severity: 'Major', summary: 'the first row is gone'})],
      ],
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
