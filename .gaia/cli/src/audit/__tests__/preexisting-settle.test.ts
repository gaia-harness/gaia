/** Which findings get the pre-existing check before a park. */
import {describe, expect, test, vi} from 'vitest';
import type {CheckRunner} from '../check-sandbox.js';
import {recordPreexisting} from '../preexisting-settle.js';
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
