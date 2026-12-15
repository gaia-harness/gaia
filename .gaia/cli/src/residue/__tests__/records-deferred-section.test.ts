import {describe, expect, test} from 'vitest';
import {finding, summary} from '../../audit/__tests__/comment-fixtures.js';
import {renderComment} from '../../audit/comment.js';
import {attributeBody} from '../attribution.js';
import {residueText} from '../leftovers.js';

const comment = renderComment(
  summary({
    findings: [
      finding({
        deferral: {by: 'driver', criterion: 3, reason: 'too far'},
        file: 'src/deferred.ts',
        line: 9,
        outcome: 'deferred',
        severity: 'Minor',
        summary: 'Rare edge case left for later. It fires only on a rerun.',
      }),
    ],
    leftovers: [
      {
        class: 'audit-recorded',
        line: 2,
        path: 'src/accepted.ts',
        severity: 'Minor',
        summary: 'Accepted as a residual.',
      },
    ],
    route: 'loop',
  })
);

describe('the residue reader and the Deferred section', () => {
  test('reads a deferred finding’s key as tracked, apart from the accepted residuals', () => {
    const {entries} = attributeBody(
      residueText('', [{authorAssociation: 'OWNER', body: comment}])
    );

    expect(
      entries.map(({disposition, key}) => [disposition, key.class, key.path])
    ).toEqual([
      ['defer', 'audit-deferred', 'src/deferred.ts'],
      ['accept', 'audit-recorded', 'src/accepted.ts'],
    ]);
    expect(entries[0]?.failure_mode).toContain(
      'Rare edge case left for later.'
    );
    expect(entries[0]?.failure_mode).toContain('It fires only on a rerun.');
  });

  test('ignores a Deferred section in a stranger’s comment', () => {
    expect(
      attributeBody(
        residueText('', [{authorAssociation: 'NONE', body: comment}])
      ).entries
    ).toEqual([]);
  });
});
