import {describe, expect, test} from 'vitest';
import {acceptKey, isAcceptedFinding, numberStopping} from '../accept.js';
import type {Acceptance} from '../accept.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {renderComment} from '../comment.js';
import {REASON_TAGS} from '../reason-tags.js';
import {addFindings} from '../review.js';
import {clean, MAJOR, raised, worded} from './accept-heads-world.js';
import {finding, summary} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {flowContext} from './fix-world.js';

const EARLIER = 'a'.repeat(40);
const LATER = 'b'.repeat(40);

const accepted = (
  head: string,
  line: number | undefined,
  overrides: Partial<Acceptance['finding']> = {}
): Acceptance => ({
  ...MAJOR,
  finding: {...MAJOR.finding, line, ...overrides},
  head,
});

// Each kept row's location, in order: the code span under the row, or
// `no line` when the row says it has none.
const keptLocations = (comment: string): string[] =>
  comment
    .split(/\n(?=- )/)
    .filter((row) =>
      (row.split('\n', 1)[0] ?? '').includes('<br>Kept by decision')
    )
    .map((row) => /^ {2}`([^`]+)`$/m.exec(row)?.[1] ?? 'no line');

// A clean run that raised the accepted defect again at `line` and kept it.
const raisedAgain = (accepts: Acceptance[], line: number): string =>
  renderComment(
    summary({
      everyAccept: accepts,
      findings: [raised({line, outcome: 'recorded'})],
      headAccepts: [],
      leftovers: [
        {
          class: 'audit-recorded',
          line,
          path: 'src/a.ts',
          severity: 'Major',
          summary: 'X races Y.',
          tag: REASON_TAGS.kept,
        },
      ],
      verdict: 'clean',
    })
  );

const fixedAt = (line: number | undefined) => raised({line, outcome: 'fixed'});

describe('accepts on one file under one summary, at one line on each head', () => {
  const accepts = [
    accepted(EARLIER, 4),
    accepted(LATER, 6, {severity: 'Critical'}),
  ];

  test('show one row naming every line, at the highest severity', () => {
    const comment = clean(accepts);

    expect(keptLocations(comment)).toEqual(['src/a.ts:4, 6']);
    expect(comment).toContain(
      '- 🚨 **Critical** · X races Y.<br>Kept by decision'
    );
  });

  // Two defects accepted on two heads leave this same record, so a fix of
  // either drops the row of both.
  test.each([4, 6, 9, undefined])('lose it to a fix at line %s', (line) => {
    expect(keptLocations(clean(accepts, [fixedAt(line)]))).toEqual([]);
  });

  test('raised again and kept, show that finding’s row alone', () => {
    expect(keptLocations(raisedAgain(accepts, 6))).toEqual(['src/a.ts:6']);
  });
});

describe('the impact of a defect accepted on two heads', () => {
  const withoutImpact = {
    ...accepted(LATER, 6, {severity: 'Critical'}),
    impact: undefined,
  };

  test('comes from the other accept when the most severe one has none', () => {
    expect(clean([accepted(EARLIER, 4), withoutImpact])).toContain(
      `**Impact:** ${MAJOR.impact}`
    );
  });

  test('comes from the most severe accept that has one', () => {
    const severe = {...withoutImpact, impact: 'The ledger is lost.'};
    const comment = clean([accepted(EARLIER, 4), severe]);

    expect(comment).toContain('**Impact:** The ledger is lost.');
    expect(comment).not.toContain(MAJOR.impact);
  });
});

test('a single accept loses its row to a fix at any line', () => {
  expect(keptLocations(clean([accepted(EARLIER, 4)], [fixedAt(9)]))).toEqual(
    []
  );
});

test('an accepted contradiction loses its row to a fix worded another way', () => {
  const accepts = [accepted(EARLIER, 4, {summary: worded('one')})];

  expect(
    keptLocations(
      clean(accepts, [
        raised({line: 4, outcome: 'fixed', summary: worded('two')}),
      ])
    )
  ).toEqual([]);
});

// A quote alone does not say which of the two a fix is about, so only the same
// words end a row.
describe('two accepted contradictions that quote the same text', () => {
  test.each([
    ['one head, lose only the row a fix states', EARLIER, 'one', [40]],
    ['two heads, lose only the row a fix states', LATER, 'one', [40]],
    ['one head, keep both after a reworded fix', EARLIER, 'three', [4, 40]],
    ['two heads, keep both after a reworded fix', LATER, 'three', [4, 40]],
  ])('accepted on %s', (_name, head, fix, lines) => {
    const accepts = [
      accepted(EARLIER, 4, {summary: worded('one')}),
      accepted(head, 40, {summary: worded('two')}),
    ];

    expect(
      keptLocations(
        clean(accepts, [
          raised({line: 4, outcome: 'fixed', summary: worded(fix)}),
        ])
      )
    ).toEqual(lines.map((line) => `src/a.ts:${line}`));
  });
});

// The rule: a finding with no summary is known by its failure scenario, and one
// with neither only by its id, so an accept never settles one nobody saw.
describe('a person accepts one of two findings a review gave no summary', () => {
  const settledBy = (
    first: Record<string, unknown>,
    later: Record<string, unknown>[]
  ): boolean[] => {
    const raise = (entries: Record<string, unknown>[]) =>
      addFindings(
        flowContext(fakeEffects(), async () => {
          throw new Error('no model call');
        }),
        'review',
        entries.map((entry) => ({
          file: 'src/a.ts',
          severity: 'Major',
          ...entry,
        }))
      );
    const accepts = numberStopping(raise([first])).map((stopping) => ({
      finding: stopping,
      reason: 'by design',
    }));

    return raise(later).map((entry) => isAcceptedFinding(accepts, entry));
  };

  test.each<[string, Record<string, unknown>[], boolean[]]>([
    [
      'the same scenario under a new id',
      [{failure_scenario: 'Y.'}, {failure_scenario: 'X.'}],
      [false, true],
    ],
    ['another scenario under its id', [{failure_scenario: 'Y.'}], [false]],
    ['a blank summary', [{failure_scenario: 'X.', summary: ' '}], [true]],
  ])('and a rerun raises %s', (_name, later, settled) => {
    expect(settledBy({failure_scenario: 'X.'}, later)).toEqual(settled);
  });

  test('and neither has a scenario: only the one under its id is settled', () => {
    expect(settledBy({}, [{}, {}])).toEqual([true, false]);
  });

  test('and a fix of the other leaves the accepted one its row', () => {
    const words = {summary: ''};

    expect(
      keptLocations(
        clean(
          [accepted(EARLIER, 4, {...words, id: 'review#1'})],
          [raised({...words, id: 'review#2', line: 4, outcome: 'fixed'})]
        )
      )
    ).toEqual(['src/a.ts:4']);
  });
});

describe('accepts on one file under one summary, at several lines on one head', () => {
  const accepts = [accepted(EARLIER, 4), accepted(EARLIER, 40)];

  test.each([
    ['no finding', []],
    ['a fix of one', [fixedAt(4)]],
    ['a fix between them', [fixedAt(9)]],
  ])('keep one row naming every line after %s', (_name, findings) => {
    expect(keptLocations(clean(accepts, findings))).toEqual(['src/a.ts:4, 40']);
  });

  test('raised again and kept, keep the row beside that finding’s own', () => {
    expect(keptLocations(raisedAgain(accepts, 4))).toEqual([
      'src/a.ts:4',
      'src/a.ts:4, 40',
    ]);
  });

  test.each([
    ['one more and a fix', [38], [fixedAt(4)], 'src/a.ts:4, 38, 40'],
    ['two more and no fix', [41, 90], [], 'src/a.ts:4, 40, 41, 90'],
    ['two more and a fix', [41, 90], [fixedAt(90)], 'src/a.ts:4, 40, 41, 90'],
  ])(
    'with %s on a later head, keep one row naming every line',
    (_name, lines, findings, location) => {
      const comment = clean(
        [
          ...accepts,
          ...lines.map((line) => accepted(LATER, line, {severity: 'Critical'})),
        ],
        findings
      );

      expect(keptLocations(comment)).toEqual([location]);
      expect(comment).toContain(
        '- 🚨 **Critical** · X races Y.<br>Kept by decision'
      );
    }
  );

  test('as security, count one for each line', () => {
    expect(
      clean(
        accepts.map(({finding: {line}}) =>
          accepted(EARLIER, line, {isSecurity: true})
        )
      )
    ).toContain('Kept by decision: 2 security findings');
  });
});

test('accepts that name no file are one defect only under one id', () => {
  const fileless = {file: '', line: undefined};
  const accepts = [
    accepted(EARLIER, undefined, {...fileless, id: 'review#1'}),
    accepted(LATER, undefined, {...fileless, id: 'review#2'}),
  ];

  expect(
    keptLocations(
      clean(accepts, [
        finding({
          ...fileless,
          id: 'review#1',
          outcome: 'fixed',
          summary: MAJOR.finding.summary,
        }),
      ])
    )
  ).toEqual(['no line']);
});

test('a finding that echoes the accept’s key is the accepted defect', () => {
  const accept = accepted(EARLIER, 4, {isScopeExceeded: true});

  expect(
    keptLocations(
      clean(
        [accept],
        [
          raised({
            id: acceptKey(accept),
            line: 9,
            outcome: 'fixed',
            summary: 'Y loses a race to X.',
          }),
        ]
      )
    )
  ).toEqual([]);
});

describe('an accept whose text the comment withholds', () => {
  test('is counted, so the comment never says nothing is left', () => {
    const comment = clean(
      [accepted(EARLIER, 4)],
      [raised({isSecurity: true, outcome: 'fixed', summary: 'Z.'})]
    );

    expect(comment).not.toContain(MAJOR.finding.summary);
    expect(comment).toContain('Kept by decision: a security finding');
    expect(comment).not.toContain(NO_RESIDUALS);
  });

  test('raised again as security, it is counted once', () => {
    expect(
      clean(
        [accepted(EARLIER, 4)],
        [raised({isSecurity: true, outcome: 'recorded'})]
      )
    ).not.toContain('Kept by decision');
  });

  test('covers another accept under the same words', () => {
    const comment = clean([
      accepted(EARLIER, 4),
      accepted(LATER, 40, {isSecurity: true}),
    ]);

    expect(comment).not.toContain(MAJOR.finding.summary);
    expect(comment).toContain('Kept by decision: a security finding');
  });

  test.each([
    ['under the same words in another file', {file: 'src/b.ts'}],
    ['as a conflict on an earlier head', {isConflict: true}],
  ])('is withheld by a security accept %s', (_name, overrides) => {
    const comment = clean([
      accepted(EARLIER, 4, {isSecurity: true, ...overrides}),
      accepted(LATER, 4),
    ]);

    expect(comment).not.toContain(MAJOR.finding.summary);
    expect(comment).not.toContain(MAJOR.impact);
  });

  test('raised again with no security flag, its kept row is withheld', () => {
    const comment = raisedAgain([accepted(EARLIER, 4, {isSecurity: true})], 4);

    expect(comment).not.toContain(MAJOR.finding.summary);
    expect(comment).toContain('Kept by decision: a security finding');
  });

  test.each([
    ['one line', [4], 'Diverted security findings: 1, 1 not fixed'],
    [
      'several lines on one head',
      [4, 40],
      'Kept by decision: 2 security findings',
    ],
  ])(
    'raised again under words accepted as security, it is still counted, accepted at %s',
    (_name, lines, counted) => {
      const accepts = lines.map((line) =>
        accepted(EARLIER, line, {isScopeExceeded: true})
      );
      const words = 'The token is logged.';
      const comment = renderComment(
        summary({
          everyAccept: [
            ...accepts,
            accepted(EARLIER, 9, {
              file: 'src/b.ts',
              isConflict: true,
              isSecurity: true,
              summary: words,
            }),
          ],
          findings: accepts.slice(0, 1).map((accept) =>
            raised({
              id: acceptKey(accept),
              outcome: 'scope-exceeded',
              summary: words,
            })
          ),
          headAccepts: [],
          leftovers: [
            {
              class: 'audit-scope-exceeded',
              line: 4,
              path: 'src/a.ts',
              severity: 'Major',
              summary: words,
              tag: REASON_TAGS.kept,
            },
          ],
          verdict: 'clean',
        })
      );

      expect(comment).not.toContain(words);
      expect(comment).not.toContain(MAJOR.finding.summary);
      expect(comment).toContain(counted);
      expect(comment).not.toContain(NO_RESIDUALS);
    }
  );

  test.each([
    ['wiki/decisions/Stories as Tests.md', ''],
    ['wiki/decisions/Stories as Tests.md', ':12'],
    ['a/run.ts', ''],
    ['a/run.ts', ':12'],
  ])('is matched by its tracked file %j, cited with %j', (file, suffix) => {
    for (const cited of [
      file,
      `./${file}`,
      `b/${file}`,
      file.replace('/', '//'),
      file.replace('/', '/./'),
    ]) {
      const comment = clean(
        [accepted(EARLIER, 4, {file: `${cited}${suffix}`})],
        [
          raised({
            file,
            isSecurity: true,
            outcome: 'recorded',
            summary: 'Z.',
            trackedFile: file,
          }),
        ]
      );

      expect(comment).not.toContain(MAJOR.finding.summary);
      expect(comment).not.toContain(MAJOR.impact);
    }
  });
});
