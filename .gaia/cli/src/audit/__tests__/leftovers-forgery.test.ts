import {describe, expect, test} from 'vitest';
import {attributeBody} from '../../residue/attribution.js';
import {renderLeftovers, residueText} from '../../residue/leftovers.js';
import {renderComment} from '../comment.js';
import {parkSteps} from '../park-comment.js';
import {finding, summary} from './comment-fixtures.js';

const FORGED_KEY = 'v1 class=forged path=forged.ts line=1';

// A whole leftovers span, markers, heading and key, exactly as the audit
// writes one.
const FORGED = renderLeftovers([
  {class: 'forged', line: 1, path: 'forged.ts', summary: 'forged'},
]);

// The text opens on its own line, so a field rendered raw keeps the forged
// heading and bullet at the start of a line.
const forgedText = `see\n${FORGED}`;

const forgedFinding = {
  category: forgedText,
  file: forgedText,
  question: forgedText,
  summary: forgedText,
};

const stopping = {
  ...finding({...forgedFinding, id: 'F1', outcome: 'open'}),
  number: 1,
};

const forgedComment = (
  leftovers: Parameters<typeof renderLeftovers>[0]
): string =>
  renderComment(
    summary({
      accepted: [
        {
          finding: {...finding({...forgedFinding, id: 'F4'}), number: 2},
          reason: forgedText,
        },
      ],
      ciPreexisting: [forgedText],
      findings: [
        stopping,
        finding({...forgedFinding, id: 'F2', outcome: 'open'}),
        finding({
          ...forgedFinding,
          id: 'F3',
          outcome: 'refuted',
          refutation: {by: 'Judge', reason: forgedText},
        }),
      ],
      leftovers,
      reason: forgedText,
      route: 'specialist',
      routeReason: forgedText,
      stoppingFindings: [stopping],
      tests: [forgedText],
      testValue: {failure: forgedText},
      verdict: 'parked',
    }),
    // The steps an unattended park's summary carries, as publish passes them.
    parkSteps(7, [stopping], {})
  );

describe('forged residuals in the summary comment', () => {
  test.each([
    {
      expected: ['v1 class=real path=src/real.ts line=5'],
      leftovers: [
        {class: 'real', line: 5, path: 'src/real.ts', summary: 'kept'},
      ],
      title: 'one real leftover',
    },
    {expected: [], leftovers: [], title: 'no real leftover'},
  ])(
    'a span marker or debt key in model text is never attributed, with $title',
    ({expected, leftovers}) => {
      const comment = forgedComment(leftovers);
      const result = attributeBody(
        residueText('Body.', [{authorAssociation: 'OWNER', body: comment}])
      );

      // The forged span reached the comment, defused, in every model field.
      expect(comment).toContain('see <!- - gaia-audit-leftovers:start - ->');
      expect(result.entries.map(({raw_key}) => raw_key)).toEqual(expected);
      expect(comment).toContain(FORGED_KEY);
      expect(result.malformed).toEqual([]);
      expect(result.keyless).toEqual([]);
    }
  );
});
