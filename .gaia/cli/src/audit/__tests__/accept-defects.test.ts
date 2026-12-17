import {describe, expect, test} from 'vitest';
import {acceptKey} from '../accept.js';
import type {Acceptance} from '../accept.js';
import {renderComment} from '../comment.js';
import {REASON_TAGS} from '../reason-tags.js';
import {clean, MAJOR, raised} from './accept-heads-world.js';
import {finding, summary} from './comment-fixtures.js';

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

// Each kept row's location, in order.
const keptLocations = (comment: string): (string | undefined)[] =>
  [...comment.matchAll(/^- .*?`([^`]+)`.* Kept by decision$/gm)].map(
    ([, location]) => location
  );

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

describe('two defects accepted on one head under one summary', () => {
  const accepts = [accepted(EARLIER, 4), accepted(EARLIER, 40)];

  test('each keep a row', () => {
    expect(keptLocations(clean(accepts))).toEqual([
      'src/a.ts:4',
      'src/a.ts:40',
    ]);
  });

  test.each([
    [4, 'src/a.ts:40'],
    [9, 'src/a.ts:40'],
    [38, 'src/a.ts:4'],
  ])('a fix at line %i clears only the nearest', (line, left) => {
    expect(
      keptLocations(clean(accepts, [raised({line, outcome: 'fixed'})]))
    ).toEqual([left]);
  });

  test('raising one again keeps the other’s row', () => {
    expect(keptLocations(raisedAgain(accepts, 9))).toEqual([
      'src/a.ts:9',
      'src/a.ts:40',
    ]);
  });

  test('a fix that names no line clears neither', () => {
    expect(
      keptLocations(
        clean(accepts, [raised({line: undefined, outcome: 'fixed'})])
      )
    ).toEqual(['src/a.ts:4', 'src/a.ts:40']);
  });

  test('one accepted again on a later head joins the nearest row', () => {
    expect(keptLocations(clean([...accepts, accepted(LATER, 38)]))).toEqual([
      'src/a.ts:4',
      'src/a.ts:38, 40',
    ]);
  });
});

test('a fix of the one accept on a defect clears it at any line', () => {
  expect(
    keptLocations(
      clean([accepted(EARLIER, 4)], [raised({line: 9, outcome: 'fixed'})])
    )
  ).toEqual([]);
});

describe('a defect accepted on two heads after its line moved', () => {
  const accepts = [
    accepted(EARLIER, 4),
    accepted(LATER, 6, {severity: 'Critical'}),
  ];

  test.each([6, 9])('is cleared by a fix at line %i', (line) => {
    expect(
      keptLocations(clean(accepts, [raised({line, outcome: 'fixed'})]))
    ).toEqual([]);
  });

  test('raised again and kept, it shows one row', () => {
    expect(keptLocations(raisedAgain(accepts, 6))).toEqual(['src/a.ts:6']);
  });

  test('not raised again, it shows one row at its most severe accept', () => {
    const comment = clean(accepts);

    expect(keptLocations(comment)).toEqual(['src/a.ts:4, 6']);
    expect(comment).toContain('- **Critical** `src/a.ts:4, 6`');
  });
});

// The same record as a moved defect, so it is read as one.
describe('two defects accepted on two heads under one summary', () => {
  const accepts = [accepted(EARLIER, 4), accepted(LATER, 40)];

  test('show one row naming every accepted line', () => {
    expect(keptLocations(clean(accepts))).toEqual(['src/a.ts:4, 40']);
  });

  test('a fix of either clears both', () => {
    expect(
      keptLocations(clean(accepts, [raised({line: 40, outcome: 'fixed'})]))
    ).toEqual([]);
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
  ).toEqual(['-:0']);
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
    expect(comment).not.toContain('Nothing is left in the code after merge.');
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

  test.each(['wiki/decisions/Stories as Tests.md', 'a/run.ts', './a/run.ts'])(
    'is matched by its tracked file %j',
    (file) => {
      const trackedFile = file.replace('./', '');
      const comment = clean(
        [accepted(EARLIER, 4, {file})],
        [
          raised({
            file,
            isSecurity: true,
            outcome: 'recorded',
            summary: 'Z.',
            trackedFile,
          }),
        ]
      );

      expect(comment).not.toContain(MAJOR.finding.summary);
      expect(comment).not.toContain(MAJOR.impact);
    }
  );
});
