import type {Acceptance} from '../accept.js';
import {renderComment} from '../comment.js';
import {proseSummary} from '../prose-summary.js';
import {publishVerdict} from '../publish.js';
import {finding, summary} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {
  contextFor,
  HEAD,
  isGh,
  summary as publishedSummary,
} from './publish-world.js';

export const RECORD = `/main/.gaia/local/protected/audit/record-${HEAD}.json`;

export const MAJOR: Acceptance = {
  finding: {
    file: 'src/a.ts',
    id: 'review#3',
    isSecurity: false,
    line: 4,
    number: 1,
    severity: 'Major',
    summary: 'X races Y.',
  },
  impact: 'Two writers corrupt the ledger.',
  reason: 'by design',
};

// This run's finding on the accepted defect.
export const raised = (overrides: Parameters<typeof finding>[0]) =>
  finding({
    file: MAJOR.finding.file,
    id: 'review#5',
    line: MAJOR.finding.line,
    severity: 'Major',
    summary: MAJOR.finding.summary,
    ...overrides,
  });

export const clean = (
  everyAccept: Acceptance[],
  findings: ReturnType<typeof finding>[] = []
): string =>
  renderComment(
    summary({everyAccept, findings, headAccepts: [], verdict: 'clean'})
  );

const github = (call: RunCall): ReturnType<typeof ok> | undefined => {
  if (isGh(call, 'repo', 'view')) return ok('o/r\n');

  if (isGh(call, 'pr', 'view')) return ok(`${HEAD}\n`);

  return undefined;
};

export const publishedRecord = (
  overrides: Parameters<typeof publishedSummary>[0]
): FakeEffects => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), publishedSummary(overrides));

  return effects;
};

/** A contradiction finding's summary: one quoted text, with the fix worded as given. */
export const worded = (fix: string): string =>
  proseSummary({criterion: 'consistent', fix, text: 'x'});
