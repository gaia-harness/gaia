/** The note the note-finding suite reports, and what reads a comment that lists it. */
import {vi} from 'vitest';
import {fetchWindowPrs} from '../../codify/tally-window-prs.js';
import {liveProvider} from '../../residue/corpus.js';
import * as runProcess from '../../util/run-process.js';
import {renderComment} from '../comment.js';
import {finding, summary} from './comment-fixtures.js';

export const NOTE = {
  file: 'src/a.ts',
  line: 4,
  rare_case: 'the heredoc is fed to bash -c',
  severity: 'Note',
  summary: 'the text is refused too',
  worst_outcome: 'the command is reworded',
};

export const kept = (overrides: {file?: string; summary?: string} = {}) => ({
  file: 'src/a.ts',
  line: 4,
  rareCase: NOTE.rare_case,
  source: 'review-1',
  summary: NOTE.summary,
  worstOutcome: NOTE.worst_outcome,
  ...overrides,
});

export const readersOf = (noteFindings: ReturnType<typeof kept>[]) => {
  const recorded = finding({outcome: 'recorded', summary: 'a real leftover'});
  const body = renderComment(
    summary({
      findings: [recorded],
      leftovers: [
        {
          class: 'audit-recorded',
          line: 4,
          path: recorded.file,
          summary: recorded.summary,
        },
      ],
      noteFindings,
    })
  );

  vi.spyOn(runProcess, 'runGh').mockImplementation((args) => {
    const pullRequest: Record<string, unknown> = {
      body: '',
      comments: [
        {
          authorAssociation: 'OWNER',
          body,
          createdAt: '2026-12-20T00:00:00Z',
          id: 'IC_1',
          includesCreatedEdit: false,
        },
      ],
      createdAt: '2026-12-20T00:00:00Z',
      headRefOid: 'a'.repeat(40),
      latestReviews: [],
      mergedAt: '2026-12-21T00:00:00Z',
      number: 7,
      reviews: [],
    };
    const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');

    return {
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify([
        Object.fromEntries(fields.map((field) => [field, pullRequest[field]])),
      ]),
    };
  });

  return {
    codify: fetchWindowPrs('/repo', new Date('2026-12-27T00:00:00Z')),
    residue: liveProvider('/repo').mergedPrs(null),
  };
};
