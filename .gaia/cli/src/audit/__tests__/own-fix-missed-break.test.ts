import {describe, expect, test} from 'vitest';
import {carryFixBreaks} from '../carried-breaks.js';
import type {AuditWorld} from './fix-review-world.js';
import {write} from './gate-manifest-repo.js';
import type {OwnFixRun} from './own-fix-world.js';
import {
  broken,
  BROKEN,
  byText,
  fixesOf,
  ownFixRun,
  parkedOn,
  recordAt,
  reported,
  SOURCE,
} from './own-fix-world.js';

const FILE = '.gaia/cli/src/b.ts';

/** The pull request's own b.ts, one line per name. */
const ORIGINAL = Array.from({length: 12}, (_, index) => `b${index + 1}`);

const writeLines = (root: string, names: readonly string[]): void => {
  write(root, FILE, names.map((name) => `const ${name} = 0;\n`).join(''));
};

const commits =
  (names: readonly string[]) =>
  ({root}: AuditWorld): void => {
    writeLines(root, names);
  };

/** `names` with the line at `line` renamed. */
const rewritten = (names: readonly string[], line: number, to: string) =>
  names.map((name, index) => (index === line - 1 ? to : name));

/**
 * A security run whose first fix and repair each commit b.ts: the first review
 * of them reports a break on `brokenLine`, and the second reports `again`. With
 * `isBreakCarried` the break is an earlier run's, so the first review reports
 * `again`. `alsoFirst` is what the first fix writes to `SOURCE` as well.
 */
const run = ({
  again,
  alsoFirst,
  brokenLine = 2,
  first,
  isBreakCarried = false,
  repair,
}: {
  again: Record<string, unknown>;
  alsoFirst?: string;
  brokenLine?: number;
  first: readonly string[];
  isBreakCarried?: boolean;
  repair: readonly string[];
}): OwnFixRun => {
  const survivor = reported({
    file: FILE,
    summary: 'the total is off',
    worked_before: false,
    ...again,
  });
  const audit = ownFixRun({
    edits: [
      (world) => {
        commits(first)(world);

        if (alsoFirst !== undefined) write(world.root, SOURCE, alsoFirst);
      },
      commits(repair),
    ],
    findings: [{isSecurity: true, severity: 'Minor'}],
    reviews:
      isBreakCarried ?
        [[survivor], []]
      : [[broken({file: FILE, line: brokenLine})], [survivor]],
  });

  writeLines(audit.world.root, ORIGINAL);
  audit.context.preAuditHead = audit.world.commit();

  return audit;
};

const FIRST = rewritten(ORIGINAL, 2, 'firstFix');

const LISTED_BREAK = {admittedAs: 'fix-break', outcome: 'recorded'};

const REPAIR = rewritten(FIRST, 2, 'repaired');

describe('a break the repair missed, reported as new by a security run', () => {
  test.each([
    [
      'a line the first fix wrote and the repair did not touch',
      {
        again: {line: 5},
        first: rewritten(FIRST, 5, 'alsoFirstFix'),
        repair: rewritten(REPAIR, 5, 'alsoFirstFix'),
      },
    ],
    [
      'a line the repair wrote',
      {
        again: {line: 9},
        first: FIRST,
        repair: rewritten(REPAIR, 9, 'alsoRepaired'),
      },
    ],
    [
      'an unchanged line beside code the first fix deleted',
      {
        again: {line: 7},
        first: FIRST.filter((name) => name !== 'b7'),
        repair: REPAIR.filter((name) => name !== 'b7'),
      },
    ],
    [
      "the break's own line, moved by lines the repair inserted above it",
      {
        again: {line: 7},
        brokenLine: 5,
        first: FIRST,
        repair: ['added1', 'added2', ...FIRST],
      },
    ],
    [
      'a report with no line',
      {again: {line: undefined}, first: FIRST, repair: REPAIR},
    ],
    [
      'an unchanged line beside lines the first fix merged into fewer',
      {
        again: {line: 6},
        brokenLine: 5,
        first: [...ORIGINAL.slice(0, 4), 'merged', ...ORIGINAL.slice(7)],
        repair: [...ORIGINAL.slice(0, 4), 'repaired', ...ORIGINAL.slice(7)],
      },
    ],
  ])('counts as that break on %s, and is listed', async (_name, script) => {
    const audit = run(script);

    await audit.run();

    expect(byText(audit, 'the total is off')).toMatchObject(LISTED_BREAK);
  });

  test('parks when it is a Major', async () => {
    const audit = run({
      again: {line: 9, severity: 'Major'},
      first: FIRST,
      repair: rewritten(REPAIR, 9, 'alsoRepaired'),
    });

    await expect(audit.run()).rejects.toMatchObject(parkedOn(/still broken/));
  });

  test('records a different defect on a line from before the audit', async () => {
    const audit = run({again: {line: 10}, first: FIRST, repair: REPAIR});

    await audit.run();

    expect(byText(audit, 'the total is off')).toMatchObject({
      outcome: 'recorded',
    });
    expect(byText(audit, 'the total is off')?.admittedAs).toBeUndefined();
  });

  /** A run whose first fix also adds a line to `SOURCE`, outside the break's file. */
  const causedElsewhere = (again: Record<string, unknown>): OwnFixRun =>
    run({
      again: {file: SOURCE, ...again},
      alsoFirst: 'const a = 1;\nconst cause = 0;\n',
      first: FIRST,
      repair: REPAIR,
    });

  test.each([
    ['a line of another file the first fix wrote', {line: 2}],
    [
      "the break's own words in another file",
      {line: 1, summary: 'the last row is gone'},
    ],
  ])('parks on %s', async (_name, again) => {
    const audit = causedElsewhere(again);

    // The security finding of the first review covers that file.
    await expect(audit.run()).rejects.toMatchObject(
      parkedOn(/still broken: a security finding/)
    );
  });

  test('records a different defect on a line of another file from before the audit', async () => {
    const audit = causedElsewhere({line: 1});

    await audit.run();

    expect(byText(audit, 'the total is off')).toMatchObject({
      outcome: 'recorded',
    });
  });

  test.each([
    ['', {}],
    [
      ', though the review says no user would notice it',
      {
        nearest_requirement: 'none',
        unnoticed_because: 'only the server log shows it',
      },
    ],
  ])(
    'repairs a new report in the file of a break an earlier run left as that break%s',
    async (_name, answers) => {
      // The earlier run's fix wrote line 8, so it predates this audit.
      const audit = run({
        again: {line: 8, ...answers},
        first: rewritten(ORIGINAL, 5, 'firstFix'),
        isBreakCarried: true,
        repair: rewritten(ORIGINAL, 5, 'repaired'),
      });

      recordAt(audit, audit.context.preAuditHead, {
        findings: [{...BROKEN, file: FILE, id: 'earlier#1', line: 5}],
      });
      carryFixBreaks(audit.context);
      await audit.run();

      expect(fixesOf(audit)).toHaveLength(2);
      expect(byText(audit, 'the total is off')).toMatchObject({
        admittedAs: 'fix-break',
        outcome: 'fixed',
      });
    }
  );
});
