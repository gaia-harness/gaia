import {describe, expect, test} from 'vitest';
import type {AuditWorld} from './fix-review-world.js';
import {write} from './gate-manifest-repo.js';
import type {OwnFixRun} from './own-fix-world.js';
import {
  broken,
  byText,
  ownFixRun,
  parkedOn,
  reported,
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
 * of them reports a break on `brokenLine`, and the second reports `again`.
 */
const run = ({
  again,
  brokenLine = 2,
  first,
  repair,
}: {
  again: Record<string, unknown>;
  brokenLine?: number;
  first: readonly string[];
  repair: readonly string[];
}): OwnFixRun => {
  const audit = ownFixRun({
    edits: [commits(first), commits(repair)],
    findings: [{isSecurity: true, severity: 'Minor'}],
    reviews: [
      [broken({file: FILE, line: brokenLine})],
      [
        reported({
          file: FILE,
          summary: 'the total is off',
          worked_before: false,
          ...again,
        }),
      ],
    ],
  });

  writeLines(audit.world.root, ORIGINAL);
  audit.context.preAuditHead = audit.world.commit();

  return audit;
};

const FIRST = rewritten(ORIGINAL, 2, 'firstFix');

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
  ])('parks on %s', async (_name, script) => {
    const audit = run(script);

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
});
