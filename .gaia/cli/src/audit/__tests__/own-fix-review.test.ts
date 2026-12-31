// gaia-line-limit: exempt until this file is split
import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {carryFixBreaks} from '../carried-breaks.js';
import {findingRow} from '../comment-finding-row.js';
import {startOwnFixReviews, takeLaterReview} from '../own-fix-review.js';
import {leftStandingTag, REASON_TAGS} from '../reason-tags.js';
import {heldRunFindings} from '../review-scope.js';
import {callResult} from './challenge-fixtures.js';
import {write} from './gate-manifest-repo.js';
import type {OwnFixRun, Route} from './own-fix-world.js';
import {
  broken,
  BROKEN,
  fixesOf,
  ownFixRun,
  parkedOn,
  recordAt,
  RED,
  reported,
  SOURCE,
} from './own-fix-world.js';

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
        reviews: [
          [broken()],
          [broken({severity: 'Major', summary: 'the first row is gone'})],
        ],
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
      'waits for CI and lists a Minor break whose repair leaves it %s',
      async (outcome) => {
        const run = ownFixRun({
          leaves: {'fix-review': {outcome}},
          reviews: [[broken()], []],
          route,
        });

        await run.run();

        expect(run.log).toContain('ci');
        expect(run.context.state.leftovers).toMatchObject([
          {severity: 'Minor', summary: 'the last row is gone'},
        ]);
      }
    );

    test('lists a Minor break of a stated requirement with the tag that offers its fix', async () => {
      const run = ownFixRun({
        leaves: {
          'fix-review': {
            outcome: 'open',
            requirement: {id: 'R1', text: 'a stated text'},
          },
        },
        reviews: [[broken()], []],
        route,
      });

      await run.run();

      expect(run.context.state.leftovers).toMatchObject([
        {tag: expect.stringMatching(/^Breaks a stated requirement:/)},
      ]);
    });

    test('lists a Minor break with the requirement the review itself names, once the brief confirms it', async () => {
      const text = 'the list keeps every row';
      const run = ownFixRun({
        leaves: {'fix-review': {outcome: 'open'}},
        reviews: [[broken({requirement: {id: 'R1', text}})], []],
        route,
      });
      const review = run.context.call;

      run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
      run.context.call = async (spec) =>
        spec.kind === 'dispute' ?
          callResult({result: `BRIEF-REQUIRES: "${text}"`})
        : review(spec);

      await run.run();

      expect(run.context.state.leftovers).toMatchObject([
        {tag: expect.stringMatching(/^Breaks a stated requirement:/)},
      ]);
    });

    test('lists a Minor break of a requirement that only the last review finds', async () => {
      const text = 'the list keeps every row';
      const summary = 'the first row is gone';
      const run = ownFixRun({
        reviews: [
          [broken()],
          [broken({requirement: {id: 'R1', text}, summary})],
        ],
        route,
      });
      const review = run.context.call;

      run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];
      run.context.call = async (spec) =>
        spec.kind === 'dispute' ?
          callResult({result: `BRIEF-REQUIRES: "${text}"`})
        : review(spec);

      await run.run();

      expect(run.context.state.leftovers).toMatchObject([
        {summary, tag: expect.stringMatching(/^Breaks a stated requirement:/)},
      ]);
    });

    test('checks the claim of an earlier finding before listing it as a break of the fix', async () => {
      const text = 'the list keeps every row';
      const run = ownFixRun({
        findings: [{requirement: {id: 'R1', text}, severity: 'Minor'}],
        leaves: {'fix-review': {outcome: 'open'}},
        reviews: [[broken({id: `${first}#1`})], []],
        route,
      });
      const review = run.context.call;
      let questions = 0;

      run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];

      run.context.call = async (spec) => {
        if (spec.kind !== 'dispute') return review(spec);

        questions += 1;

        return callResult({result: 'BRIEF-SILENT'});
      };

      await run.run();

      expect(questions).toBe(1);
      expect(run.context.state.leftovers).toHaveLength(1);
      expect(run.context.state.leftovers[0]?.requirement).toBeUndefined();
    });

    test('marks every break when a requirement check stops the run', async () => {
      const text = 'the list keeps every row';
      const run = ownFixRun({
        reviews: [
          [
            broken({severity: 'Critical', summary: 'the list is gone'}),
            broken({requirement: {id: 'R1', text}}),
          ],
        ],
        route,
      });
      const review = run.context.call;

      run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];

      run.context.call = async (spec) => {
        if (spec.kind !== 'dispute') return review(spec);

        throw new AuditStop('interrupted', 'rate limit');
      };

      await expect(run.run()).rejects.toMatchObject({verdict: 'interrupted'});
      expect(
        run.context.state.findings.filter(
          ({admittedAs}) => admittedAs === 'fix-break'
        )
      ).toMatchObject([
        {summary: 'the list is gone'},
        {summary: 'the last row is gone'},
      ]);
    });

    test('keeps the claim of a break whose requirement check never answered, and the next run checks it', async () => {
      const text = 'the list keeps every row';
      const stopped = ownFixRun({
        reviews: [[broken({requirement: {id: 'R1', text}})]],
        route,
      });
      const review = stopped.context.call;

      stopped.context.state.requirements = [
        {id: 'R1', source: 'issue #1', text},
      ];

      stopped.context.call = async (spec) => {
        if (spec.kind !== 'dispute') return review(spec);

        throw new AuditStop('interrupted', 'rate limit');
      };

      await expect(stopped.run()).rejects.toMatchObject({
        verdict: 'interrupted',
      });
      const kept = stopped.context.state.findings.find(
        ({admittedAs}) => admittedAs === 'fix-break'
      )!;

      expect(kept.requirement).toEqual({id: 'R1', text});
      // The summary states no claim that no check confirmed.
      expect(leftStandingTag(kept, () => true)).toBe(REASON_TAGS.anotherRun);
      expect(findingRow({}, kept).join('\n')).not.toContain(text);

      const next = ownFixRun({
        leaves: {review: {outcome: 'open'}},
        reviews: [[]],
        route,
      });
      const asked: string[] = [];
      const nextReview = next.context.call;

      next.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];

      next.context.call = async (spec) => {
        if (spec.kind !== 'dispute') return nextReview(spec);

        asked.push(spec.label);

        return callResult({result: `BRIEF-REQUIRES: "${text}"`});
      };
      recordAt(next, next.context.preAuditHead, {
        findings: [{...BROKEN, requirement: {id: 'R1', text}}],
      });
      carryFixBreaks(next.context);

      await next.run();

      expect(asked).toEqual([expect.stringContaining('Requirement check')]);
      expect(
        next.context.state.findings.find(({id}) => id === BROKEN.id)
      ).toMatchObject({admittedAs: 'fix-break', requirement: {text}});
    });

    test('checks the claim a later review adds to a break that had none', async () => {
      const text = 'the list keeps every row';
      const run = ownFixRun({
        leaves: {'fix-review': {outcome: 'open'}},
        reviews: [
          [broken()],
          [broken({id: BROKEN.id, requirement: {id: 'R1', text}})],
        ],
        route,
      });
      const review = run.context.call;
      let questions = 0;

      run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];

      run.context.call = async (spec) => {
        if (spec.kind !== 'dispute') return review(spec);

        questions += 1;

        return callResult({result: 'BRIEF-SILENT'});
      };

      await run.run();

      expect(questions).toBe(1);
      expect(
        run.context.state.findings.find(({id}) => id === BROKEN.id)?.requirement
      ).toBeUndefined();
    });

    test('records that the check confirmed the claim of a break, and the next run does not ask again', async () => {
      const text = 'the list keeps every row';
      const confirmed = ownFixRun({
        reviews: [[broken({requirement: {id: 'R1', text}})], []],
        route,
      });
      const asked: string[] = [];

      const answerWith = (run: OwnFixRun): void => {
        const review = run.context.call;

        run.context.state.requirements = [{id: 'R1', source: 'issue #1', text}];

        run.context.call = async (spec) => {
          if (spec.kind !== 'dispute') return review(spec);

          asked.push(spec.label);

          return callResult({result: `BRIEF-REQUIRES: "${text}"`});
        };
      };

      answerWith(confirmed);
      await confirmed.run();

      const held = heldRunFindings(confirmed.context.state.findings).find(
        ({fix_break: isFixBreak}) => isFixBreak === true
      );

      expect(held?.requirement).toEqual({admitted: true, id: 'R1', text});

      asked.length = 0;

      const next = ownFixRun({
        leaves: {review: {outcome: 'open'}},
        reviews: [[]],
        route,
      });

      answerWith(next);
      recordAt(next, next.context.preAuditHead, {
        findings: [{...BROKEN, requirement: held?.requirement}],
      });
      carryFixBreaks(next.context);
      await next.run();

      expect(asked).toEqual([]);
      expect(
        next.context.state.findings.find(({id}) => id === BROKEN.id)
      ).toMatchObject({admittedAs: 'fix-break', requirement: {text}});
    });

    test('parks on a Minor security break its one repair leaves open', async () => {
      const run = ownFixRun({
        leaves: {
          'fix-review': {
            isFlaggedSecurity: true,
            isSecurity: true,
            outcome: 'open',
          },
        },
        reviews: [[broken()], []],
        route,
      });

      await expect(run.run()).rejects.toMatchObject(parkedOn(/still broken/));
    });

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

test.each([
  [
    false,
    /asked for another fix of fix-review-held#1 and the run has none left/,
  ],
  [true, /asked for another fix of a security finding/],
])(
  'the light route gets no redirect for a security test still failing after its one repair (security: %s)',
  async (isSecurity, reason) => {
    const run = ownFixRun({
      heldOut: {
        'fix-review': [
          {isSecurity, severity: 'Major', source: 'security-test-access'},
        ],
      },
      judge: {'fix-review-held#1': {decision: 'redirect'}},
      reviews: [[broken()], []],
      route: 'light',
    });

    await expect(run.run()).rejects.toMatchObject(parkedOn(reason));
    expect(fixesOf(run)).toHaveLength(2);
  }
);

test('the light route fixes a red CI after a repair that commits nothing, and still gives the gate none', async () => {
  const run = ownFixRun({
    ci: [RED],
    edits: [
      (world) => {
        write(world.root, SOURCE, 'const a = 2;\n');
      },
      undefined,
    ],
    findings: [{severity: 'Minor'}],
    reviews: [[reported({id: 'review#1', worked_before: false})], []],
    route: 'light',
  });

  await run.run();

  expect(fixesOf(run)).toHaveLength(3);
  expect(run.gateLimits).toEqual([0]);
});

test('the light route gives the final gate one repair after a first fix whose review found nothing', async () => {
  const run = ownFixRun({reviews: [[]], route: 'light'});

  await run.run();

  expect(run.specs).toHaveLength(1);
  expect(run.gateLimits).toEqual([1]);
});

test('the light route reviews no commit of comments and docs a later stage makes', () => {
  const run = ownFixRun({route: 'light'});
  const reviews = startOwnFixReviews(run.context.preAuditHead);
  const fix = run.world.fix(() => {
    write(run.world.root, 'wiki/a.md', 'A page.\n');
  });

  expect(takeLaterReview(run.context, reviews, {fix, label: 'prose'})).toBe(
    false
  );
  expect(reviews.spent).toBe(0);
});

test('the light route parks on a final-gate repair that lands after both reviews', async () => {
  const run = ownFixRun({
    gateRepair: (world) => {
      write(world.root, SOURCE, 'const a = 9;\n');
    },
    reviews: [[broken()], []],
    route: 'light',
  });

  await expect(run.run()).rejects.toMatchObject(
    parkedOn(/changed code after both fix reviews were spent/)
  );
  expect(run.gateLimits).toEqual([0]);
  expect(run.specs).toHaveLength(2);
});

test('the light route parks on a Major its one repair missed, before the final gate', async () => {
  const missed = reported({
    id: 'review#1',
    severity: 'Major',
    worked_before: false,
  });
  let isGateReached = false;
  const run = ownFixRun({
    gateRepair: (world) => {
      isGateReached = true;
      write(world.root, SOURCE, 'const a = 9;\n');
    },
    reviews: [[missed], [missed]],
    route: 'light',
  });

  await expect(run.run()).rejects.toMatchObject(
    parkedOn(/confirmed Major was left open/)
  );
  expect(isGateReached).toBe(false);
  expect(fixesOf(run)).toHaveLength(2);
});

test('the light route reviews a CI fix past its bound, and no other commit', () => {
  const run = ownFixRun({route: 'light'});
  const reviews = {
    ...startOwnFixReviews(run.context.preAuditHead),
    isCiFixNext: true,
    spent: 2,
  };
  const fix = run.world.fix(() => {
    write(run.world.root, SOURCE, 'const a = 9;\n');
  });

  expect(takeLaterReview(run.context, reviews, {fix, label: 'ci'})).toBe(true);
  expect(() =>
    takeLaterReview(run.context, reviews, {fix, label: 'prose'})
  ).toThrow('after both fix reviews were spent');
});
