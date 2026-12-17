import {describe, expect, test} from 'vitest';
import {attributeBody} from '../../residue/attribution.js';
import {residueText} from '../../residue/leftovers.js';
import type {Acceptance} from '../accept.js';
import {echoedAcceptSection, refutedSection} from '../comment-attention.js';
import {renderComment, SUMMARY_MARKER} from '../comment.js';
import {finding, summary} from './comment-fixtures.js';

const MINOR_REFUTED = finding({
  outcome: 'refuted',
  refutation: {by: 'Challenger', reason: 'The guard exists.'},
  severity: 'Minor',
  summary: 'A null id slips past.',
});

describe('a finding row', () => {
  test('a Minor row shows no severity', () => {
    const rows = [
      ...refutedSection([MINOR_REFUTED]),
      ...echoedAcceptSection([
        {...MINOR_REFUTED, echoedAccept: 'An old wording.'},
      ]),
    ];

    expect(rows.join('\n')).not.toContain('Minor');
  });

  test('a Major row shows its severity', () => {
    expect(
      refutedSection([{...MINOR_REFUTED, severity: 'Major'}]).join('\n')
    ).toContain('- **Major** `src/a.ts:4` A null id slips past.');
  });
});

const accepted = (line: number, severity: 'Critical' | 'Major') =>
  ({
    finding: {
      file: 'src/a.ts',
      id: 'review#3',
      isSecurity: false,
      line,
      number: 1,
      severity,
      summary: 'X races Y.',
    },
    reason: 'by design',
  }) satisfies Acceptance;

test('two accepted findings on one file with one summary at different lines each keep a row', () => {
  const comment = renderComment(
    summary({
      everyAccept: [accepted(4, 'Critical'), accepted(40, 'Major')],
      headAccepts: [],
      verdict: 'clean',
    })
  );

  expect(comment).toContain('`src/a.ts:4` X races Y. Kept by decision');
  expect(comment).toContain('`src/a.ts:40` X races Y. Kept by decision');
});

test('one defect accepted again on a later head at a moved line keeps one row, at its most severe accept', () => {
  const comment = renderComment(
    summary({
      everyAccept: [
        {...accepted(40, 'Major'), head: 'a'.repeat(40)},
        accepted(45, 'Critical'),
      ],
      headAccepts: [],
      verdict: 'clean',
    })
  );

  expect(comment).toContain('`src/a.ts:45` X races Y. Kept by decision');
  expect(comment).not.toContain('`src/a.ts:40`');
});

test('a later head that accepts again only one of two such defects drops neither', () => {
  const earlier = 'a'.repeat(40);
  const comment = renderComment(
    summary({
      everyAccept: [
        {...accepted(10, 'Major'), head: earlier},
        {...accepted(50, 'Major'), head: earlier},
        accepted(55, 'Critical'),
      ],
      headAccepts: [],
      verdict: 'clean',
    })
  );

  expect(comment).toContain('`src/a.ts:10` X races Y. Kept by decision');
  expect(comment).toContain('`src/a.ts:55` X races Y. Kept by decision');
});

test('a new comment’s deferred span is read back as deferred', () => {
  const comment = renderComment(
    summary({
      findings: [
        finding({
          file: 'src/new.ts',
          line: 9,
          outcome: 'deferred',
          severity: 'Minor',
          summary: 'A slow path.',
        }),
      ],
      verdict: 'clean',
    })
  );

  expect(comment).toContain(SUMMARY_MARKER);

  const {entries} = attributeBody(
    residueText('', [{authorAssociation: 'OWNER', body: comment}])
  );

  expect(
    entries.map(({disposition, key}) => [disposition, key.path, key.line])
  ).toEqual([['defer', 'src/new.ts', 9]]);
});
