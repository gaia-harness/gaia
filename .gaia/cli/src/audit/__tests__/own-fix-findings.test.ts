// gaia-line-limit: exempt until this file is split
import {describe, expect, test} from 'vitest';
import {readFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {carryFixBreaks} from '../carried-breaks.js';
import {runAudit} from '../index.js';
import {TEST_VALUE_SOURCE} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import {PROTECTED_CODE} from './fix-review-world.js';
import {write} from './gate-manifest-repo.js';
import {captureOutput, OPTIONS, passingEffects} from './index-harness.js';
import {
  broken,
  BROKEN,
  byText,
  fixesOf,
  ownFixRun,
  parkedOn,
  recordAt,
  reported,
} from './own-fix-world.js';

captureOutput();

describe("the default audit's review of its own fix", () => {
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

  describe('of a weak test', () => {
    const weak = {
      id: 'test-value#1',
      severity: 'Minor' as const,
      source: TEST_VALUE_SOURCE,
      summary: 'Weak test: saves a row',
    };

    test('is told of the fix, and lists the test as still weak when it reports that it did not hold', async () => {
      const run = ownFixRun({
        findings: [{severity: 'Minor'}, weak],
        reviews: [[reported({id: weak.id, worked_before: false})]],
      });

      await run.run();

      const handed = readFileSync(
        path.join(
          run.context.auditFolder,
          'own-fix-review-1-prior-findings.json'
        ),
        'utf8'
      );

      expect(handed).toContain(weak.summary);
      expect(fixesOf(run)).toHaveLength(1);
      expect(run.context.state.findings).toHaveLength(2);
      expect(byText(run, weak.summary)?.outcome).toBe('recorded');
      expect(run.context.state.leftovers).toMatchObject([
        {impact: 'the list loses its last row', summary: weak.summary},
      ]);
    });

    test('keeps a report that a required case is still unproven', async () => {
      const run = ownFixRun({
        findings: [{severity: 'Minor'}, weak],
        reviews: [
          [
            reported({
              id: weak.id,
              requirement: {id: 'Q1', text: 'A refused save is shown.'},
              worked_before: false,
            }),
          ],
        ],
      });

      await run.run();

      expect(byText(run, 'the last row is gone')).toBeDefined();
    });

    test('keeps a report whose severity names no tier', async () => {
      const run = ownFixRun({
        findings: [{severity: 'Minor'}, weak],
        reviews: [
          [
            {
              ...reported({id: weak.id, worked_before: false}),
              severity: 'important',
            },
          ],
          [],
        ],
      });

      await run.run();

      expect(byText(run, 'the last row is gone')).toBeDefined();
    });

    test('keeps a report marked as security by its category alone', async () => {
      const run = ownFixRun({
        findings: [{severity: 'Minor'}, weak],
        reviews: [
          [
            reported({
              category: ' Security',
              id: weak.id,
              worked_before: false,
            }),
          ],
        ],
      });

      await run.run();

      expect(byText(run, 'the last row is gone')).toBeDefined();
    });

    test.each([
      [
        'names a requirement',
        {requirement: {id: 'Q1', text: 'A refused save is shown.'}},
      ],
      ['grades it above Minor', {severity: 'Major'}],
    ])(
      'lists the test as still weak beside its own finding when the report %s',
      async (_name, overrides) => {
        const run = ownFixRun({
          findings: [{severity: 'Minor'}, weak],
          reviews: [
            [reported({...overrides, id: weak.id, worked_before: false})],
            [],
          ],
        });

        await run.run();

        expect(byText(run, weak.summary)?.outcome).toBe('recorded');
        expect(byText(run, 'the last row is gone')).toBeDefined();
      }
    );

    test('lists the test as fixed once a later round repairs the finding raised beside it', async () => {
      const run = ownFixRun({
        findings: [{severity: 'Minor'}, weak],
        reviews: [[reported({id: weak.id, severity: 'Major'})], []],
      });

      await run.run();

      expect(byText(run, 'the last row is gone')?.outcome).toBe('fixed');
      expect(byText(run, weak.summary)?.outcome).toBe('fixed');
      expect(run.context.state.leftovers).toEqual([]);
    });

    test('lists the test as fixed when the run parks after that repair', async () => {
      const run = ownFixRun({
        ci: [{kind: 'green'}, {kind: 'parks'}],
        findings: [{severity: 'Minor'}, weak],
        reviews: [[reported({id: weak.id, severity: 'Major'})], []],
      });

      await runAudit(passingEffects(), OPTIONS, async ({state}) => {
        try {
          await run.run();
        } finally {
          state.findings.push(...run.context.state.findings);
        }
      });

      expect(byText(run, 'the last row is gone')?.outcome).toBe('fixed');
      expect(byText(run, weak.summary)?.outcome).toBe('fixed');
    });

    const laterReason = 'a refused save is still not asserted';

    test.each([
      [
        'the later reason after a finding of its own, then a plain report',
        {severity: 'Major'},
        {},
        laterReason,
      ],
      [
        'the later reason after a security report, then a plain report',
        {security: true},
        {},
        laterReason,
      ],
      [
        'the later reason after a finding of its own, then a Major one',
        {severity: 'Major'},
        {severity: 'Major'},
        laterReason,
      ],
      [
        'the later reason after a finding of its own, then one naming a requirement',
        {severity: 'Major'},
        {requirement: {id: 'Q1', text: 'A refused save is shown.'}},
        laterReason,
      ],
      [
        'the earlier reason after a finding of its own, then a security report',
        {severity: 'Major'},
        {security: true},
        'the list loses its last row',
      ],
    ])(
      'shows %s, on a test two reviews report as weak',
      async (_name, earlier, later, reason) => {
        const run = ownFixRun({
          findings: [
            {severity: 'Minor'},
            {...weak, failureScenario: 'asserts nothing'},
          ],
          reviews: [
            // Naming no `worked_before`, so a repair and a second review follow.
            [reported({...earlier, id: weak.id})],
            [
              reported({
                failure_scenario: laterReason,
                id: weak.id,
                line: 9,
                summary: 'the save is not asserted',
                worked_before: false,
                ...later,
              }),
            ],
          ],
        });

        // A finding of its own that no repair is left for can park the run.
        await run.run().catch(() => undefined);

        expect(byText(run, weak.summary)).toMatchObject({
          failureScenario: reason,
          outcome: 'recorded',
        });
      }
    );

    test.each([
      [
        'a plain report follows in the same answer',
        [
          [
            reported({id: weak.id, severity: 'Major'}),
            reported({id: weak.id, worked_before: false}),
          ],
          [],
        ],
      ],
      [
        'a plain report comes first in the same answer',
        [
          [
            reported({id: weak.id, worked_before: false}),
            reported({id: weak.id, severity: 'Major'}),
          ],
          [],
        ],
      ],
      [
        'a later review files another finding under it',
        [
          [reported({id: weak.id, severity: 'Major'})],
          [
            reported({
              id: weak.id,
              line: 9,
              requirement: {id: 'Q1', text: 'keeps the order'},
              severity: 'Minor',
              summary: 'the order is wrong',
              worked_before: false,
            }),
          ],
        ],
      ],
    ])(
      'keeps the test listed as still weak when %s',
      async (_name, reviews) => {
        const run = ownFixRun({findings: [{severity: 'Minor'}, weak], reviews});

        await run.run();

        expect(byText(run, 'the last row is gone')?.outcome).toBe('fixed');
        expect(byText(run, weak.summary)?.outcome).toBe('recorded');
      }
    );

    test("shows a plain report's reason over that of a finding later in the same answer", async () => {
      const plainReason = 'a refused save is still not asserted';
      const run = ownFixRun({
        findings: [{severity: 'Minor'}, weak],
        reviews: [
          [
            reported({
              failure_scenario: plainReason,
              id: weak.id,
              worked_before: false,
            }),
            reported({id: weak.id, severity: 'Major'}),
          ],
          [],
        ],
      });

      await run.run();

      expect(byText(run, weak.summary)).toMatchObject({
        failureScenario: plainReason,
        outcome: 'recorded',
      });
    });

    const secret = 'any visitor can read the admin token';

    test.each([
      ['flagged security', {failure_scenario: secret, security: true}],
      [
        'in the security category',
        {category: ' Security', failure_scenario: secret},
      ],
      [
        'flagged security, with its words in the summary alone',
        {failure_scenario: '', security: true, summary: secret},
      ],
      [
        'in the security category, with its words in the summary alone',
        {category: 'security', failure_scenario: '', summary: secret},
      ],
    ])(
      "copies no words of a security report into the weak test's row when the report is %s",
      async (_name, overrides) => {
        const run = ownFixRun({
          findings: [
            {severity: 'Minor'},
            {...weak, failureScenario: 'asserts nothing'},
          ],
          reviews: [
            [reported({...overrides, id: weak.id, worked_before: false})],
            [],
          ],
        });

        await run.run();

        // The run did read the report: its own finding holds the words.
        expect(JSON.stringify(run.context.state.findings)).toContain(secret);

        // A run turned security publishes no rows, so the finding the row is
        // built from is checked too.
        const weakFinding = byText(run, weak.summary);

        expect(weakFinding).toMatchObject({
          failureScenario: 'asserts nothing',
          outcome: 'recorded',
        });
        expect(JSON.stringify(weakFinding)).not.toContain(secret);
        expect(
          JSON.stringify(
            run.context.state.leftovers.filter(
              ({summary}) => summary === weak.summary
            )
          )
        ).not.toContain(secret);
      }
    );

    test('repairs what it broke, as a finding of its own', async () => {
      const run = ownFixRun({
        findings: [{severity: 'Minor'}, weak],
        reviews: [[broken({id: weak.id})], []],
      });

      await run.run();

      expect(fixesOf(run)).toHaveLength(2);
      expect(byText(run, weak.summary)?.outcome).toBe('fixed');
      expect(byText(run, 'the last row is gone')).toMatchObject({
        admittedAs: 'fix-break',
        outcome: 'fixed',
      });
    });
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

  test('counts as a break one reported for a finding an earlier answer called harmless, and lists it', async () => {
    const again = {id: 'first-review#1', summary: 'still wrong'};
    const run = ownFixRun({
      reviews: [
        [reported({...again, rare_and_harmless: true, worked_before: false})],
        [broken(again)],
      ],
    });

    await run.run();

    expect(run.context.state.findings).toEqual([
      expect.objectContaining({
        admittedAs: 'fix-break',
        id: 'first-review#1',
        outcome: 'recorded',
      }),
    ]);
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

  test.each([true, false])(
    'spends no repair on a harmless break reported again with a claim the brief rejects, worked_before %s',
    async (workedBefore) => {
      const text = 'the list keeps every row';
      const run = ownFixRun({
        findings: [],
        reviews: [
          [
            reported({
              id: BROKEN.id,
              rare_and_harmless: true,
              requirement: {id: 'R1', text},
              worked_before: workedBefore,
            }),
          ],
        ],
        route: 'light',
      });
      const review = run.context.call;

      run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
      run.context.call = async (spec) =>
        spec.kind === 'dispute' ?
          callResult({result: 'BRIEF-SILENT'})
        : review(spec);
      recordAt(run, run.context.preAuditHead);
      carryFixBreaks(run.context);
      await run.run();

      expect(fixesOf(run)).toEqual(['fix review own-fix-review-1#1']);
      expect(run.context.state.findings).toMatchObject([
        {
          notes: expect.arrayContaining([
            "an audit's fix broke it: rare and harmless, recorded",
          ]),
          outcome: 'recorded',
        },
      ]);
      expect(
        run.context.state.findings[0]?.notes.filter((note) =>
          note.includes('rare and harmless')
        )
      ).toHaveLength(1);
    }
  );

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

  test('repairs again a security fix that missed, which such a run cannot name', async () => {
    const run = ownFixRun({
      findings: [{isSecurity: true, severity: 'Minor'}],
      reviews: [[reported({worked_before: false})], []],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(2);
  });

  test('parks when a security run finds the repair of a break still wrong', async () => {
    const run = ownFixRun({
      findings: [{isSecurity: true, severity: 'Minor'}],
      reviews: [[broken()], [reported({worked_before: false})]],
    });

    await expect(run.run()).rejects.toMatchObject(parkedOn(/still broken/));
    expect(run.specs).toHaveLength(2);
  });

  test('records an older defect a security run finds beside a break it repaired', async () => {
    const file = '.gaia/cli/src/b.ts';
    const run = ownFixRun({
      findings: [{isSecurity: true, severity: 'Minor'}],
      reviews: [
        [broken({file})],
        [
          reported({
            file,
            line: 5,
            summary: 'an old defect',
            worked_before: false,
          }),
        ],
      ],
    });

    await run.run();

    expect(byText(run, 'an old defect')).toMatchObject({outcome: 'recorded'});
    expect(byText(run, 'an old defect')?.admittedAs).toBeUndefined();
  });

  test('repairs a break reported under the id of a Minor the fix left open', async () => {
    const run = ownFixRun({
      leaves: {review: {outcome: 'open'}},
      reviews: [[broken({id: 'first-review#1'})], []],
    });

    await run.run();

    expect(fixesOf(run)).toEqual([
      'fix review first-review#1',
      'fix fix-review first-review#1',
    ]);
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
