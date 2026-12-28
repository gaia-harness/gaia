/** The tools that read a pull request's audits: they read its summaries, and nothing else the audit writes there. */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fetchWindowPrs} from '../../codify/tally-window-prs.js';
import {liveProvider} from '../../residue/corpus.js';
import * as runProcess from '../../util/run-process.js';
import {renderComment} from '../comment.js';
import {
  findingText,
  PLAIN_MARKER,
  runMarker,
  THREAD_MARKER,
} from '../finding-threads-text.js';
import {finding, summary} from './comment-fixtures.js';

const NOW = new Date('2026-12-27T00:00:00Z');

afterEach(() => vi.restoreAllMocks());

const LEFT = finding({outcome: 'recorded', summary: 'The total skips a row.'});

// The summary of a run that left `lines` of the file in the code.
const summaryText = (lines: readonly number[]): string =>
  renderComment(
    summary({
      findings: lines.map((line) => ({...LEFT, id: `F${line}`, line})),
      leftovers: lines.map((line) => ({
        class: 'audit-recorded',
        line,
        path: LEFT.file,
        summary: LEFT.summary,
      })),
    })
  );

const comment = (body: string) => ({
  authorAssociation: 'OWNER',
  body,
  createdAt: '2026-12-20T00:00:00Z',
  id: 'IC_1',
});

const review = (body: string) => ({
  authorAssociation: 'OWNER',
  body,
  submittedAt: '2026-12-20T01:00:00Z',
});

// `gh pr list` with one merged pull request: it gives the fields asked for alone.
const answerWith = (reviews: readonly string[]): void => {
  const pullRequest: Record<string, unknown> = {
    body: 'Closes #1',
    comments: [comment(summaryText([4]))],
    createdAt: '2026-12-20T00:00:00Z',
    headRefOid: 'a'.repeat(40),
    mergedAt: '2026-12-21T00:00:00Z',
    number: 7,
    reviews: reviews.map(review),
  };

  vi.spyOn(runProcess, 'runGh').mockImplementation((args) => {
    const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');

    return {
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify([
        Object.fromEntries(fields.map((field) => [field, pullRequest[field]])),
      ]),
    };
  });
};

describe.each([
  ['residue', () => liveProvider('/repo').mergedPrs(null)],
  ['codify', () => fetchWindowPrs('/repo', NOW)],
])('%s', (_name, read) => {
  test('reads nothing from a reply or from a review with no summary yet', () => {
    answerWith([]);

    const without = read();
    const text = findingText(LEFT);

    answerWith([`${PLAIN_MARKER}\n${text}`, `${runMarker('r1')}\n${text}`]);

    expect(JSON.stringify(without)).toContain(LEFT.file);
    expect(read()).toEqual(without);
  });

  test('reads a summary that is the body of a review', () => {
    answerWith([]);

    const without = read();

    answerWith([summaryText([4, 9])]);

    expect(read()).not.toEqual(without);
  });
});

test('gaia-next.sh knows the audit’s threads by the marker the audit writes', () => {
  const script = readFileSync(
    path.join(import.meta.dirname, '../../../../scripts/gaia-next.sh'),
    'utf8'
  );

  expect(script).toContain(`\naudit_thread_marker='${THREAD_MARKER}'\n`);
});
