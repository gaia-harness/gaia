import {describe, expect, test} from 'vitest';
import {attributeBody} from '../../residue/attribution.js';
import {residueText} from '../../residue/leftovers.js';
import type {Acceptance} from '../accept.js';
import {echoedAcceptSection} from '../comment-attention.js';
import {refutedSection} from '../comment-closed.js';
import {renderComment, SUMMARY_MARKER} from '../comment.js';
import {finding, summary} from './comment-fixtures.js';

const MINOR_REFUTED = finding({
  outcome: 'refuted',
  refutation: {by: 'Challenger', reason: 'The guard exists.'},
  severity: 'Minor',
  summary: 'A null id slips past.',
});

describe('a finding row', () => {
  test('a Minor row shows its dot and severity word', () => {
    const rows = [
      ...refutedSection(summary({findings: [MINOR_REFUTED]})),
      ...echoedAcceptSection(
        summary({
          findings: [
            {
              ...MINOR_REFUTED,
              echoedAccept: 'An old wording.',
              outcome: 'fixed',
            },
          ],
        })
      ),
    ].join('\n');

    expect(rows).toContain(
      '- 🔵 **Minor** · A null id slips past.<br>Challenger: The guard exists.'
    );
    expect(rows).toContain(
      '- 🔵 **Minor** · A null id slips past.<br>Accepted as: An old wording.'
    );
  });

  test('a Major row shows its severity', () => {
    expect(
      refutedSection(
        summary({findings: [{...MINOR_REFUTED, severity: 'Major'}]})
      ).join('\n')
    ).toContain('- 🔴 **Major** · A null id slips past.<br>');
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

test('two accepted findings on one file with one summary share a row naming both lines', () => {
  const comment = renderComment(
    summary({
      everyAccept: [accepted(4, 'Critical'), accepted(40, 'Major')],
      headAccepts: [],
      verdict: 'clean',
    })
  );

  expect(comment).toContain('· X races Y.<br>Kept by decision');
  expect(comment).toContain('  `src/a.ts:4, 40`');
  expect(comment.split('X races Y.')).toHaveLength(2);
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
