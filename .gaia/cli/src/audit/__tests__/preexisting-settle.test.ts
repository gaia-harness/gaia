/** Which findings get the pre-existing check before a park. */
import {describe, expect, test, vi} from 'vitest';
import type {CheckRunner} from '../check-sandbox.js';
import {FixAbandoned} from '../fix-abandoned.js';
import type {FlowSteps} from '../flow-steps.js';
import {
  dropRecordedReRaised,
  recordPreexisting,
} from '../preexisting-settle.js';
import {fixRound, withReopened} from '../run-repair.js';
import {sameDefectPrefix} from '../same-defect.js';
import {preexistingLine, writeSecurityRecord} from '../security-record.js';
import type {Finding} from '../state.js';
import {finding, flowContext, newWorld, worldEffects} from './fix-world.js';

const SECURITY = {isSecurity: true} as const;
const CRITICAL = {severity: 'Critical'} as const;

describe('recordPreexisting', () => {
  test.each<[string, Partial<Finding>, boolean]>([
    ['an open Major', {}, true],
    ['an open Critical', CRITICAL, true],
    ['a protected Critical', {...CRITICAL, outcome: 'protected'}, true],
    ['a Major past its scope budget', {outcome: 'scope-exceeded'}, true],
    // This one does not park the run.
    ['a protected Major', {outcome: 'protected'}, false],
    ['a Minor', {severity: 'Minor'}, false],
    ['a fixed Major', {outcome: 'fixed'}, false],
    ['a Major that is not security', {isSecurity: false}, false],
    [
      'a Major marked security only for its file',
      {isFlaggedSecurity: false},
      false,
    ],
    ['a failing security test', {source: 'security-test-1'}, false],
    [
      'a discarded security test',
      {discardedTestTargets: ['review#1'], source: 'review'},
      false,
    ],
    ['a requirement conflict', {challenger: 'requirement-conflict'}, false],
  ])('%s', async (_name, overrides, isChecked) => {
    const isWorking = vi.fn<CheckRunner['isWorking']>(async () => false);
    const context = flowContext(worldEffects(newWorld()), async () => {
      throw new Error('no sandbox, so no call');
    });
    const target = finding({...SECURITY, ...overrides});
    const before = {...target};

    await expect(
      recordPreexisting(context, [target], {
        isWorking,
        run: async () => 'unclear',
      })
    ).resolves.toEqual([before]);
    expect(isWorking).toHaveBeenCalledTimes(Number(isChecked));
  });
});

// A sibling takes its origin's flag even when the origin is held only for its
// file, so the origin's own flag decides.
test.each<[string, boolean]>([
  ['flagged by its reviewer', true],
  ['marked security only for its file', false],
])('a sibling of a finding %s', async (_name, isOriginFlagged) => {
  const isWorking = vi.fn<CheckRunner['isWorking']>(async () => false);
  const context = flowContext(worldEffects(newWorld()), async () => {
    throw new Error('no sandbox, so no call');
  });
  const sibling = finding({
    ...SECURITY,
    id: 'sibling#1',
    isFlaggedSecurity: true,
    source: 'sibling',
    summary: `${sameDefectPrefix('review#1')} returns the wrong constant`,
  });

  context.state.findings.push(
    finding({
      ...SECURITY,
      isFlaggedSecurity: isOriginFlagged,
      outcome: 'fixed',
    }),
    sibling
  );

  await recordPreexisting(context, [sibling], {
    isWorking,
    run: async () => 'unclear',
  });

  expect(isWorking).toHaveBeenCalledTimes(Number(isOriginFlagged));
});

// Every row but the first is a second finding of its own, which parks unless it
// is proven too.
test.each<[string, Partial<Finding>, boolean]>([
  ['the same file, line and problem', {}, true],
  ['another file', {file: 'src/other.ts'}, false],
  ['another line', {line: 90}, false],
  ['another problem', {summary: 'leaks the key'}, false],
])(
  'a review raising a recorded finding again with %s',
  (_name, overrides, isFolded) => {
    const context = flowContext(worldEffects(newWorld()), async () => {
      throw new Error('no call');
    });
    const recorded = finding({
      ...SECURITY,
      line: 4,
      outcome: 'recorded',
      preexisting: {
        base: 'b'.repeat(40),
        edits: [],
        head: 'c'.repeat(40),
        method: 'calls limit()',
        results: {
          base: 'present',
          edited: 'absent',
          empty: 'absent',
          head: 'present',
        },
        script: '# harmless',
      },
    });
    const raised = finding({
      ...SECURITY,
      id: 'pr-review#1',
      isFlaggedSecurity: true,
      line: 4,
      ...overrides,
    });

    context.state.findings.push(recorded, raised);

    expect(dropRecordedReRaised(context, [raised])(raised)).toBe(!isFolded);
    expect(context.state.findings).toHaveLength(isFolded ? 1 : 2);
  }
);

test.each<[string, Partial<Finding>, string]>([
  ['the same file, line and problem', {}, '1 security finding '],
  [
    'the same line with another problem',
    {summary: 'leaks the key'},
    '2 security findings ',
  ],
  ['another line', {line: 90}, '2 security findings '],
  ['another file', {file: 'src/other.ts'}, '2 security findings '],
])('two recorded findings citing %s', (_name, overrides, counted) => {
  const recorded: Partial<Finding> = {
    ...SECURITY,
    line: 4,
    outcome: 'recorded',
    preexisting: {
      base: 'b'.repeat(40),
      edits: [],
      head: 'c'.repeat(40),
      method: 'calls limit()',
      results: {
        base: 'present',
        edited: 'absent',
        empty: 'absent',
        head: 'present',
      },
      script: '# harmless',
    },
  };
  const findings = [
    finding(recorded),
    finding({...recorded, id: 'pr-review#1', ...overrides}),
  ];

  expect(
    preexistingLine(
      {effects: worldEffects(newWorld()), mainRoot: '/main', pr: 12},
      {accepted: [], findings},
      '/main/security-12.json'
    )
  ).toContain(counted);
});

const PROVEN: NonNullable<Finding['preexisting']> = {
  base: 'b'.repeat(40),
  edits: [],
  head: 'c'.repeat(40),
  method: 'calls limit()',
  results: {
    base: 'present',
    edited: 'absent',
    empty: 'absent',
    head: 'present',
  },
  script: '# harmless',
};

test('a later review raising a recorded finding again adds nothing', async () => {
  const context = flowContext(worldEffects(newWorld()), async () => {
    throw new Error('no call');
  });
  const flagged = {...SECURITY, isFlaggedSecurity: true};
  const recorded = finding({
    ...flagged,
    outcome: 'recorded',
    preexisting: PROVEN,
  });
  const raised = finding({...flagged, id: 'fix-review-1#1'});

  context.state.findings.push(recorded);

  const {found} = await withReopened(context, async () => {
    context.state.findings.push(raised);

    return [raised];
  });

  expect(found).toEqual([]);
  expect(context.state.findings).toEqual([recorded]);
});

test.each<[Finding['severity'], Finding['severity'], Finding['severity']]>([
  ['Major', 'Critical', 'Critical'],
  ['Critical', 'Major', 'Critical'],
])(
  'a recorded %s raised again as %s is recorded as %s',
  (severity, raisedSeverity, expected) => {
    const context = flowContext(worldEffects(newWorld()), async () => {
      throw new Error('no call');
    });
    const flagged = {...SECURITY, isFlaggedSecurity: true};
    const recorded = finding({
      ...flagged,
      outcome: 'recorded',
      preexisting: PROVEN,
      severity,
    });
    const raised = finding({
      ...flagged,
      id: 'pr-review#1',
      severity: raisedSeverity,
    });

    context.state.findings.push(recorded, raised);
    dropRecordedReRaised(context, [raised]);

    expect(context.state.findings).toEqual([recorded]);
    expect(recorded.severity).toBe(expected);
  }
);

test('a rerun on accepts that fixes a recorded finding no longer reports it', () => {
  const effects = worldEffects(newWorld());
  const context = {effects, mainRoot: '/main', pr: 12};
  const flagged = {...SECURITY, isFlaggedSecurity: true};
  const parked = writeSecurityRecord(context, 'head-1', [
    finding({...flagged, outcome: 'recorded', preexisting: PROVEN}),
  ]);
  const findings = [finding({...flagged, id: 'pr-review#1', outcome: 'fixed'})];
  const rerun = writeSecurityRecord(
    {...context, isAdded: true},
    'head-2',
    findings
  );

  expect(rerun).toBe(parked);
  expect(JSON.parse(effects.readFile(rerun ?? '') ?? '')).toMatchObject({
    findings: [],
  });
  expect(
    preexistingLine(context, {accepted: [{}], findings}, rerun)
  ).toBeUndefined();
});

// A re-report can reopen a recorded finding, which keeps its earlier proof.
test('an abandoned fix of a reopened finding that keeps its proof is not retried', async () => {
  const context = flowContext(worldEffects(newWorld()), async () => {
    throw new Error('no call');
  });
  const reopened = finding({...SECURITY, preexisting: PROVEN});
  const runFix = vi
    .fn<FlowSteps['runFix']>()
    .mockRejectedValue(new Error('retried'))
    .mockResolvedValueOnce({
      abandoned: new FixAbandoned('fix gate: red', 'red'),
      after: 'head-1',
      before: 'head-1',
      heldOut: [],
      isCommitted: false,
    });

  await fixRound(
    {
      context,
      heldOut: [],
      steps: {checkDirection: async () => undefined, runFix},
    },
    'review',
    [reopened]
  );

  expect(runFix).toHaveBeenCalledTimes(1);
});

test('a finding whose abandoned fix discarded a security test is not checked', async () => {
  const isWorking = vi.fn<CheckRunner['isWorking']>(async () => false);
  const context = flowContext(worldEffects(newWorld()), async () => {
    throw new Error('no sandbox, so no call');
  });
  const target = finding({...SECURITY, outcome: 'scope-exceeded'});

  context.state.findings.push(
    target,
    finding({
      ...SECURITY,
      discardedTestTargets: [target.id],
      id: 'security-test-1#1',
      outcome: 'recorded',
      source: 'security-test-1',
    })
  );

  await expect(
    recordPreexisting(context, [target], {
      isWorking,
      run: async () => 'unclear',
    })
  ).resolves.toEqual([target]);
  expect(isWorking).not.toHaveBeenCalled();
});
