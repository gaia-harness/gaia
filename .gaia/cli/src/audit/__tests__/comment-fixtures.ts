/** The summary comment's test inputs, shared by the suites that render it. */
import type {AuditSummary} from '../comment.js';
import type {SpecialistAuditSignal} from '../signal.js';
import type {Finding, ModelCallRecord} from '../state.js';

export const finding = (overrides: Partial<Finding> = {}): Finding => ({
  category: 'correctness',
  failureScenario: '',
  file: 'src/a.ts',
  id: 'F1',
  isSecurity: false,
  line: 4,
  notes: [],
  outcome: 'fixed',
  severity: 'Major',
  source: 'first-review',
  summary: 'a | pipe\nand newline',
  ...overrides,
});

const call = (
  label: string,
  wallSeconds: number,
  overrides: Partial<ModelCallRecord> = {}
): ModelCallRecord => ({
  cliCostUsd: 9,
  exitCode: 0,
  kind: 'review',
  label,
  model: 'opus',
  sessionId: label,
  step: label,
  usageByModel: {},
  wallSeconds,
  ...overrides,
});

const SONNET = 'claude-sonnet-5-5';

const OPUS = 'claude-opus-5-5';

const quietSignal: SpecialistAuditSignal = {
  findingCounts: {critical: 0, major: 0, security: 0},
  firedPaths: [],
  isFired: false,
  reasons: [],
};

// Mockup (a): a clean default audit with no findings.
export const summary = (
  overrides: Partial<AuditSummary> = {}
): AuditSummary => ({
  accepted: [],
  calls: [call('Brief', 12), call('Review', 211), call('Test value check', 27)],
  ciPreexisting: [],
  findings: [],
  head: '4e7beff99'.padEnd(40, '0'),
  isEveryStageRun: true,
  isSpecialistRequested: false,
  isUnattended: false,
  leftovers: [],
  oracles: '',
  pricedCalls: [
    {costUsd: 0.21, model: SONNET},
    {costUsd: 0.84, model: OPUS},
    {costUsd: 0.07, model: SONNET},
  ],
  reason: '',
  requirementQuestions: [],
  requirements: [
    {id: 'R1', source: 'prompt', text: 'Keep the flag'},
    {id: 'R2', source: 'issue', text: 'Name the audit'},
    {id: 'R3', source: 'pr', text: 'Show the model'},
  ],
  route: 'default',
  routeReason: '',
  rulings: [],
  securityTests: [],
  sources: {
    captureRows: 12,
    droppedRows: 0,
    issues: [],
    sessions: 2,
    usedPrDescription: true,
  },
  specialistAuditSignal: quietSignal,
  stoppingFindings: [],
  tests: [],
  testValue: {checked: 0, recorded: 0},
  verdict: 'clean',
  wallSeconds: 250,
  ...overrides,
});
