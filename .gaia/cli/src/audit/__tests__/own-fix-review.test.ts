// gaia-line-limit: exempt until this file is split
import {describe, expect, test} from 'vitest';
import {readFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {PROTECTED_CODE} from './fix-review-world.js';
import {write} from './gate-manifest-repo.js';
import type {OwnFixRun, Route} from './own-fix-world.js';
import {broken, ownFixRun, reported, SOURCE} from './own-fix-world.js';
import type {ScriptedCi} from './run-harness.js';

const RED: ScriptedCi = {
  findings: [{summary: 'check x fails'}],
  kind: 'new-failures',
};

const fixesOf = ({log}: OwnFixRun): string[] =>
  log.filter((line) => line.startsWith('fix '));

const byText = ({context}: OwnFixRun, summary: string) =>
  context.state.findings.find((entry) => entry.summary === summary);

const parkedOn = (reason: RegExp) => ({
  message: expect.stringMatching(reason) as string,
  verdict: 'parked',
});

describe.each<Route>(['default', 'light'])(
  "the review of the audit's own fix, %s route",
  (route) => {
    // The first review's step, which names its findings.
    const first = route === 'default' ? 'first-review' : 'review';

    test('repairs a Minor break once, reviews the repair, and each review is a new read-only session', async () => {
      const run = ownFixRun({reviews: [[broken()], []], route});

      await run.run();

      expect(fixesOf(run)).toEqual([
        `fix review ${first}#1`,
        'fix fix-review own-fix-review-1#1',
      ]);

      const [before, repaired, after] = run.context.state.fixes.flatMap(
        (fix, index) => (index === 0 ? [fix.before, fix.after] : [fix.after])
      );

      expect(run.specs).toMatchObject([
        {model: 'opus', shape: 'readOnly', step: 'own-fix-review-1'},
        {model: 'opus', shape: 'readOnly', step: 'own-fix-review-2'},
      ]);
      expect(run.specs[0]?.prompt).toContain(`${before}...${repaired}`);
      expect(run.specs[1]?.prompt).toContain(`${repaired}...${after}`);

      for (const spec of run.specs) expect(spec.resume).toBeUndefined();
    });

    test('parks and names what the second review finds broken, with no third round', async () => {
      const run = ownFixRun({
        reviews: [[broken()], [broken({summary: 'the first row is gone'})]],
        route,
      });

      await expect(run.run()).rejects.toMatchObject(
        parkedOn(/still broken: .*own-fix-review-2#1/)
      );
      expect(run.specs).toHaveLength(2);
      expect(fixesOf(run)).toHaveLength(2);
      // Only the default audit has run every stage by its second review.
      expect(run.context.state.isEveryStageRun).toBe(route === 'default');
    });

    test('parks on a Major break its one repair leaves open, with no judge', async () => {
      const run = ownFixRun({
        leaves: {'fix-review': {outcome: 'open'}},
        reviews: [[broken({severity: 'Major'})], []],
        route,
      });

      await expect(run.run()).rejects.toMatchObject(
        parkedOn(/still broken: .*own-fix-review-1#1/)
      );
      expect(fixesOf(run)).toHaveLength(2);
      expect(run.specs).toHaveLength(1);
    });

    test.each(['recorded', 'polish', 'open'] as const)(
      'parks on a break whose repair leaves it %s',
      async (outcome) => {
        const run = ownFixRun({
          leaves: {'fix-review': {outcome}},
          reviews: [[broken()], []],
          route,
        });

        await expect(run.run()).rejects.toMatchObject(
          parkedOn(/still broken: .*own-fix-review-1#1/)
        );
      }
    );

    const missedAs = (severity: string) => {
      const missed = reported({
        id: `${first}#1`,
        severity,
        summary: 'still wrong',
        worked_before: false,
      });

      return ownFixRun({reviews: [[missed], [missed]], route});
    };

    test('a Major two fixes missed is open again, and parks', async () => {
      const run = missedAs('Major');

      await expect(run.run()).rejects.toMatchObject(
        parkedOn(/confirmed Major was left open/)
      );
      expect(fixesOf(run)).toEqual([
        `fix review ${first}#1`,
        `fix fix-review ${first}#1`,
      ]);
      expect(run.specs).toHaveLength(2);
    });

    test('a Minor two fixes missed is recorded, and the run ends clean', async () => {
      const run = missedAs('Minor');

      await run.run();

      expect(run.context.state.findings[0]).toMatchObject({
        id: `${first}#1`,
        outcome: 'recorded',
      });
      expect(fixesOf(run)).toHaveLength(2);
      expect(run.specs).toHaveLength(2);
    });

    test.each([
      ['commits nothing', undefined],
      [
        'changes only comments and docs',
        (world: OwnFixRun['world']) => {
          write(world.root, SOURCE, '// Why it is one.\nconst a = 1;\n');
          write(world.root, 'wiki/a.md', 'A page.\n');
        },
      ],
    ])('makes no review call when the fix %s', async (_, edit) => {
      const run = ownFixRun({edits: [edit], route});

      await run.run();

      expect(run.specs).toEqual([]);
    });
  }
);

describe('the default audit', () => {
  test('hands the reviewer the finding and the commit, never what the fixer said', async () => {
    const run = ownFixRun({
      findings: [{severity: 'Minor', summary: 'the row is wrong'}],
      reviews: [[]],
    });

    await run.run();

    const handed = readFileSync(
      path.join(
        run.context.auditFolder,
        'own-fix-review-1-prior-findings.json'
      ),
      'utf8'
    );

    expect(handed).toContain('the row is wrong');
    expect(`${handed}${run.specs[0]?.prompt}`).not.toContain('the fixer says');
  });

  test('records a rare and harmless break, an older defect and what the fix wrote badly, each with a true reason', async () => {
    const run = ownFixRun({
      reviews: [
        [
          broken({rare_and_harmless: true, summary: 'a rare flicker'}),
          reported({
            severity: 'Major',
            summary: 'an old defect',
            worked_before: false,
          }),
          reported({
            from_fix: true,
            summary: 'a new test that proves nothing',
            worked_before: false,
          }),
        ],
      ],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(1);
    expect(byText(run, 'a rare flicker')).toMatchObject({
      notes: ["an audit's fix broke it: rare and harmless, recorded"],
      outcome: 'recorded',
    });
    expect(byText(run, 'an old defect')).toMatchObject({
      notes: ["nothing the audit's fix broke: recorded, not repaired"],
      outcome: 'recorded',
    });
    expect(byText(run, 'a new test that proves nothing')).toMatchObject({
      notes: [
        "the audit's fix wrote it and broke nothing with it: recorded, not repaired",
      ],
      outcome: 'recorded',
    });
    expect(
      Object.fromEntries(
        run.context.state.leftovers.map(({summary, tag}) => [summary, tag])
      )
    ).toEqual({
      'a new test that proves nothing': "Written by the audit's fix",
      'an old defect': "Older than the audit's fix",
      'a rare flicker': 'Rare and harmless',
    });
  });

  test('hands the reviewer the weak test its fix was asked to tighten', async () => {
    const run = ownFixRun({
      findings: [
        {
          severity: 'Minor',
          source: 'test-value',
          summary: 'Weak test: it reads one row',
        },
      ],
      reviews: [[]],
    });

    await run.run();

    expect(
      readFileSync(
        path.join(
          run.context.auditFolder,
          'own-fix-review-1-prior-findings.json'
        ),
        'utf8'
      )
    ).toContain('Weak test: it reads one row');
  });

  test('repairs faulty code the fix wrote when it is Critical', async () => {
    const run = ownFixRun({
      reviews: [
        [
          reported({
            from_fix: true,
            severity: 'Critical',
            worked_before: false,
          }),
        ],
        [],
      ],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(2);
  });

  test('records what a security run is told the fix wrote badly', async () => {
    const run = ownFixRun({
      findings: [{isSecurity: true, severity: 'Minor'}],
      reviews: [[reported({from_fix: true, worked_before: false})]],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(1);
  });

  test('parks on a break reported for a finding an earlier answer called harmless', async () => {
    const again = {id: 'first-review#1', summary: 'still wrong'};
    const run = ownFixRun({
      reviews: [
        [reported({...again, rare_and_harmless: true, worked_before: false})],
        [broken(again)],
      ],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/still broken: .*first-review#1/)
    );
  });

  test('ends clean when the second review calls a break rare and harmless', async () => {
    const run = ownFixRun({
      reviews: [
        [broken()],
        [broken({id: 'own-fix-review-1#1', rare_and_harmless: true})],
      ],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(2);
    expect(byText(run, 'the last row is gone')?.outcome).toBe('recorded');
  });

  test('publishes no requirement claim that no check of the brief read', async () => {
    const text = 'The list shows every row the person saved.';
    const run = ownFixRun({
      reviews: [
        [reported({requirement: {id: 'Q1', text}, worked_before: false})],
      ],
    });

    run.context.state.requirements = [{id: 'Q1', source: 'message', text}];
    await run.run();

    expect(run.context.state.leftovers).toMatchObject([
      {summary: 'the last row is gone'},
    ]);
    expect(run.context.state.leftovers[0]?.requirement).toBeUndefined();
  });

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

  test('repairs what claims to be rare and harmless but is a Major', async () => {
    const run = ownFixRun({
      reviews: [[broken({rare_and_harmless: true, severity: 'Major'})], []],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(2);
  });

  test('takes a new finding that does not say whether it worked before as a break', async () => {
    const run = ownFixRun({reviews: [[reported()], []]});

    await run.run();

    expect(fixesOf(run)).toHaveLength(2);
  });

  test('repairs a half-closed security hole the review cites in another file', async () => {
    const run = ownFixRun({
      findings: [{isSecurity: true, severity: 'Minor'}],
      reviews: [
        [
          reported({
            file: '.gaia/cli/src/b.ts',
            security: true,
            severity: 'Critical',
            worked_before: false,
          }),
        ],
        [],
      ],
    });

    await run.run();

    expect(fixesOf(run)).toEqual([
      'fix review first-review#1',
      'fix fix-review own-fix-review-1#1',
    ]);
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

  test('repairs again a security fix that missed, which such a run cannot name', async () => {
    const run = ownFixRun({
      findings: [{isSecurity: true, severity: 'Minor'}],
      reviews: [[reported({worked_before: false})], []],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(2);
  });

  test('reads only the fix when it touched a protected path', async () => {
    const run = ownFixRun({
      edits: [
        (world) => {
          write(world.root, PROTECTED_CODE, 'exit 1\n');
        },
      ],
      reviews: [[]],
    });

    // The pull request's own change, which a widened review would read.
    write(run.world.root, '.gaia/cli/src/b.ts', 'const b = 2;\n');
    run.context.preAuditHead = run.world.commit();

    await run.run();

    const [fix] = run.context.state.fixes;

    expect(run.specs[0]?.prompt).toContain(`${fix?.before}...${fix?.after}`);
    expect(run.specs[0]?.prompt).not.toContain(`${run.context.base}...`);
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

  test('parks on a red CI once both reviews are spent', async () => {
    const run = ownFixRun({
      ci: [{kind: 'green'}, RED],
      reviews: [[broken()], []],
    });

    await expect(run.run()).rejects.toMatchObject(
      parkedOn(/CI red: check x fails/)
    );
    expect(fixesOf(run)).toHaveLength(2);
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

  test('makes no review call when the merge base has no prompt for it', async () => {
    const run = ownFixRun({});

    rmSync(
      path.join(
        run.context.machineryRoot,
        '.gaia/audit/prompts/review-own-fix.md'
      )
    );
    await run.run();

    expect(run.specs).toEqual([]);
  });
});
