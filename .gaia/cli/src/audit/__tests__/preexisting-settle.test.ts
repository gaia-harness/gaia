/** Which findings get the pre-existing check before a park. */
import {describe, expect, test, vi} from 'vitest';
import type {CheckRunner} from '../check-sandbox.js';
import {
  dropRecordedReRaised,
  recordPreexisting,
} from '../preexisting-settle.js';
import {sameDefectPrefix} from '../same-defect.js';
import {preexistingLine} from '../security-record.js';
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

// A later review words the same hole its own way, so it is recorded again.
test.each<[string, Partial<Finding>, string]>([
  ['the same file and line', {}, '1 security finding '],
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
    finding({
      ...recorded,
      id: 'pr-review#1',
      summary: 'worded again',
      ...overrides,
    }),
  ];

  expect(
    preexistingLine(
      {effects: worldEffects(newWorld()), mainRoot: '/main', pr: 12},
      {accepted: [], findings},
      '/main/security-12.json'
    )
  ).toContain(counted);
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
