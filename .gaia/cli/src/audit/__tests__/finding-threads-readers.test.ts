import {afterEach, expect, test, vi} from 'vitest';
/** The tools that read a pull request's comments: the audit's threads on it change nothing they read. */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fetchWindowPrs} from '../../codify/tally-window-prs.js';
import {liveProvider} from '../../residue/corpus.js';
import * as runProcess from '../../util/run-process.js';
import {renderComment} from '../comment.js';
import {
  findingText,
  PLAIN_MARKER,
  THREAD_MARKER,
} from '../finding-threads-text.js';
import {finding, summary} from './comment-fixtures.js';

const NOW = new Date('2026-12-27T00:00:00Z');

afterEach(() => vi.restoreAllMocks());

const LEFT = finding({outcome: 'recorded', summary: 'The total skips a row.'});

// The summary comment of a run that left `lines` of the file in the code.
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
  includesCreatedEdit: false,
});

// `gh pr list` with one merged pull request: it gives the fields asked for alone.
const answerWith = (threads: readonly string[]): void => {
  const pullRequest: Record<string, unknown> = {
    body: 'Closes #1',
    comments: [comment(summaryText([4]))],
    createdAt: '2026-12-20T00:00:00Z',
    headRefOid: 'a'.repeat(40),
    latestReviews: threads.map(comment),
    mergedAt: '2026-12-21T00:00:00Z',
    number: 7,
    reviews: threads.map(comment),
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

test.each([
  ['residue', () => liveProvider('/repo').mergedPrs(null)],
  ['codify', () => fetchWindowPrs('/repo', NOW)],
])('%s reads the same with and without threads', (_name, read) => {
  answerWith([]);

  const without = read();

  answerWith([`${PLAIN_MARKER}\n${findingText(LEFT)}`, summaryText([4, 9])]);

  expect(JSON.stringify(without)).toContain(LEFT.file);
  expect(read()).toEqual(without);
});

test('gaia-next.sh knows the audit’s threads by the marker the audit writes', () => {
  const script = readFileSync(
    path.join(import.meta.dirname, '../../../../scripts/gaia-next.sh'),
    'utf8'
  );

  expect(script).toContain(`\naudit_thread_marker='${THREAD_MARKER}'\n`);
});
