import {afterEach, describe, expect, test, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {finding, summary} from '../../audit/__tests__/comment-fixtures.js';
import {renderComment} from '../../audit/comment.js';
import * as runProcess from '../../util/run-process.js';
import {attributeBody} from '../attribution.js';
import {liveProvider} from '../corpus.js';
import {residueText, SUMMARY_MARKER} from '../leftovers.js';
import type {PrComment, PrReview} from '../leftovers.js';

const FIRST = '2026-12-20T00:00:00Z';
const SECOND = '2026-12-21T00:00:00Z';

// The summary of a run that left a finding on each of `lines` in the code.
const leaving = (...lines: number[]) => ({
  authorAssociation: 'OWNER',
  body: renderComment(
    summary({
      findings: lines.map((line) =>
        finding({file: 'src/a.ts', id: `F${line}`, line, outcome: 'recorded'})
      ),
      leftovers: lines.map((line) => ({
        class: 'audit-recorded',
        line,
        path: 'src/a.ts',
        summary: 'The total skips a row.',
      })),
    })
  ),
});

const offeredLines = (
  comments: readonly PrComment[],
  reviews?: readonly PrReview[]
): number[] =>
  attributeBody(residueText('', comments, reviews)).entries.map(
    ({key}) => key.line
  );

describe('the residue reader over several audit summaries', () => {
  // The first run left lines 4 and 9; the second fixed line 4.
  test.each([
    {
      comments: [],
      name: 'two reviews',
      reviews: [
        {...leaving(4, 9), submittedAt: FIRST},
        {...leaving(9), submittedAt: SECOND},
      ],
    },
    {
      comments: [{...leaving(4, 9), createdAt: FIRST}],
      name: 'a comment, then a review',
      reviews: [{...leaving(9), submittedAt: SECOND}],
    },
    {
      comments: [{...leaving(9), createdAt: SECOND}],
      name: 'a review, then a comment',
      reviews: [{...leaving(4, 9), submittedAt: FIRST}],
    },
  ])(
    'a finding the later run fixed is not offered, posted as $name',
    ({comments, reviews}) => {
      expect(offeredLines(comments, reviews)).toEqual([9]);
    }
  );

  test('a clean later run leaves nothing to offer', () => {
    expect(
      offeredLines(
        [],
        [
          {...leaving(4), submittedAt: FIRST},
          {...leaving(), submittedAt: SECOND},
        ]
      )
    ).toEqual([]);
  });

  test.each([
    {
      name: 'a stranger’s summary',
      review: {...leaving(), authorAssociation: 'NONE', submittedAt: SECOND},
    },
    {
      name: 'a review that is no summary',
      review: {
        authorAssociation: 'OWNER',
        body: 'Looks good.',
        submittedAt: SECOND,
      },
    },
    {
      name: 'a draft review nobody posted',
      review: {...leaving(), submittedAt: null},
    },
  ])('$name does not replace the newest one', ({review}) => {
    expect(
      offeredLines([], [{...leaving(4), submittedAt: FIRST}, review])
    ).toEqual([4]);
  });
});

describe('the live corpus', () => {
  afterEach(() => vi.restoreAllMocks());

  test('reads a summary posted as a review', () => {
    const pullRequest: Record<string, unknown> = {
      body: 'Closes #1',
      comments: [],
      createdAt: FIRST,
      headRefOid: 'a'.repeat(40),
      mergedAt: SECOND,
      number: 7,
      reviews: [{...leaving(4), submittedAt: FIRST}],
    };

    // As `gh` does, it gives only the fields asked for.
    vi.spyOn(runProcess, 'runGh').mockImplementation((args) => ({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify([
        Object.fromEntries(
          (args[args.indexOf('--json') + 1] ?? '')
            .split(',')
            .map((field) => [field, pullRequest[field]])
        ),
      ]),
    }));

    const result = liveProvider('/repo').mergedPrs(null);

    expect(result.ok && result.prs[0]?.body).toContain('path=src/a.ts line=4');
  });
});

test('gaia-next.sh knows an audit summary by the marker the audit writes', () => {
  const script = readFileSync(
    path.join(import.meta.dirname, '../../../../scripts/gaia-next.sh'),
    'utf8'
  );

  expect(script).toContain(`\naudit_summary_marker='${SUMMARY_MARKER}'\n`);
});
