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

/** The lines the record lists after a rerun on accepts, and what the run prints. */
const recordAfterRerun = (earlier: Finding, later: Finding) => {
  const effects = worldEffects(newWorld());
  const context = {effects, mainRoot: '/main', pr: 12};

  writeSecurityRecord(context, 'head-1', [earlier]);

  const file = writeSecurityRecord({...context, isAdded: true}, 'head-2', [
    later,
  ]);
  const record = JSON.parse(effects.readFile(file ?? '') ?? '') as {
    findings: Finding[];
  };

  return {
    entries: record.findings.map(({line}) => line),
    printed: preexistingLine(
      context,
      {accepted: [{}], findings: [later]},
      file
    ),
  };
};

const OPEN = {...SECURITY, line: 4, raisedAt: 'commit-1'} as const;
const RECORDED = {
  ...OPEN,
  outcome: 'recorded',
  preexisting: PROVEN,
} as const;

// Only an exact match is the same finding: an entry too many is acceptable, a
// lost one is not.
test.each<[string, Partial<Finding>, boolean]>([
  ['the same file, line and problem', {}, false],
  ['the same problem on another line', {line: 90}, true],
  ['the same line of another commit', {raisedAt: 'commit-2'}, true],
  ['the same problem in another file', {file: 'src/other.ts'}, true],
  ['another problem on the line', {summary: 'leaks the key'}, true],
])('a rerun on accepts that fixes %s', (_name, overrides, isKept) => {
  const {entries, printed} = recordAfterRerun(
    finding(RECORDED),
    finding({...OPEN, id: 'x#1', outcome: 'fixed', ...overrides})
  );

  expect(entries).toEqual(isKept ? [4] : []);
  expect(printed?.startsWith('1 security finding ') ?? false).toBe(isKept);
});

test.each<[string, Partial<Finding>]>([
  ['file', {file: ''}],
  ['line', {line: undefined}],
  ['commit', {raisedAt: undefined}],
])(
  'fixing a finding with no %s keeps a recorded one with none',
  (_name, gap) => {
    expect(
      recordAfterRerun(
        finding({...RECORDED, ...gap}),
        finding({...OPEN, id: 'x#1', outcome: 'fixed', ...gap})
      ).entries
    ).toHaveLength(1);
  }
);

// `record-<head>.json` leaves security findings out, so a rerun can reuse an id.
test.each<[string, Partial<Finding>, Partial<Finding>, number]>([
  ['proven, on the same line', {}, RECORDED, 1],
  ['proven, on another line', {}, {...RECORDED, line: 90}, 2],
  ['open, in another commit', {}, {raisedAt: 'commit-2'}, 2],
  ['open, at a higher severity', {}, CRITICAL, 2],
  ['open, once refuted', {outcome: 'refuted'}, {}, 2],
  ['open, for another scenario', {}, {failureScenario: 'it leaks'}, 2],
  ['open, once proven', RECORDED, {}, 1],
])(
  'a rerun on accepts finding the same id %s',
  (_name, before, after, count) => {
    const {entries, printed} = recordAfterRerun(
      finding({...OPEN, ...before}),
      finding({...OPEN, ...after})
    );

    expect(entries).toHaveLength(count);
    expect(printed !== undefined).toBe('preexisting' in after);
  }
);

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
