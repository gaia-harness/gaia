import {describe, expect, test} from 'vitest';
import {
  admitCall,
  findingStop,
  projectFinding,
  settlingStop,
} from './budget.js';

describe('the budget stop', () => {
  const money = {
    answeredKinds: new Set(['judge']),
    highestByKind: {judge: 0.8},
    limitUsd: 750,
    spentUsd: 0,
  };

  test('finding stops at three quarters of the cap, so fixes can still land', () => {
    expect(findingStop(1000)).toBe(750);
  });

  test('the last 15% of the cap is never spent on calls', () => {
    expect(settlingStop(1000)).toBe(850);
  });

  test.each([
    {
      name: 'room for the next call',
      reservedUsd: 0,
      spentUsd: 700,
      starts: true,
    },
    {
      name: 'the next call alone could pass the limit',
      reservedUsd: 0,
      spentUsd: 749,
      starts: false,
    },
    {
      name: 'calls already running hold what is left',
      reservedUsd: 49,
      spentUsd: 700,
      starts: false,
    },
  ])('$name', ({reservedUsd, spentUsd, starts}) => {
    expect(
      admitCall({...money, kind: 'judge', reservedUsd, spentUsd}).isAdmitted
    ).toBe(starts);
  });

  test('a kind only ever refused at no cost still reserves a first call', () => {
    expect(
      admitCall({
        ...money,
        answeredKinds: new Set(),
        highestByKind: {judge: 0},
        kind: 'judge',
        reservedUsd: 0,
      }).reserveUsd
    ).toBe(3);
  });

  test('a call may spend at most what it reserved', () => {
    expect(admitCall({...money, kind: 'judge', reservedUsd: 0})).toStrictEqual({
      isAdmitted: true,
      reserveUsd: 1.6,
    });
  });
});

describe('the projection stop', () => {
  const plan = [
    {
      batchesDone: 10,
      doneUnits: 500,
      id: 'judge',
      measured: {units: 400, usd: 16},
      priorRate: 0.01,
    },
    {
      batchesDone: 0,
      doneUnits: 0,
      id: 'confirm',
      measured: {units: 0, usd: 0},
      priorRate: 0.05,
    },
  ];

  test('a measured rate replaces the assumed one after 10 batches', () => {
    expect(
      projectFinding({
        spentUsd: 20,
        stages: [
          {...plan[0]!, totalUnits: 1500},
          {...plan[1]!, totalUnits: 100},
        ],
      })
    ).toStrictEqual({isMeasured: true, totalUsd: 65});
  });

  test('before 10 batches there is no measured projection to stop on', () => {
    expect(
      projectFinding({
        spentUsd: 18,
        stages: [{...plan[0]!, batchesDone: 9, totalUnits: 1500}],
      }).isMeasured
    ).toBe(false);
  });
});
