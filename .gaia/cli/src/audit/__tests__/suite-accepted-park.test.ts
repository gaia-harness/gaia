/** A failing full test suite and a person's accept: an accept never waives the suite. */
import {expect, test} from 'vitest';
import {acceptedPark} from '../accept.js';
import type {AuditSummary} from '../comment.js';
import {acceptableStopping} from '../leftover-settle.js';
import {publishVerdict} from '../publish.js';
import {emptyAuditState, SUITE_SOURCE} from '../state.js';
import {owedFile} from '../suite-owed.js';
import {argvOf, fail} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {
  acceptContext,
  finding,
  OTHER_HEAD,
  parked,
  published,
  rerunAcceptedPark,
  seedAccepts,
  stoppingFile,
} from './park-accept-world.js';
import {contextFor, HEAD, summary} from './publish-world.js';

const OWED_FILE = owedFile({mainRoot: '/main', pr: 12});

test('a park offers the other standing findings, never the failing suite', () => {
  const stopping = finding({id: 'review#1'});
  const standing = finding({id: 'review#2'});
  const suite = finding({
    challenger: 'stands',
    file: '',
    id: 'test-suite#1',
    source: SUITE_SOURCE,
  });

  expect(acceptableStopping([stopping], [stopping, suite, standing])).toEqual([
    stopping,
    standing,
  ]);
});

test('a park that stopped on the failing suite never offers it', () => {
  const stopping = finding({id: 'review#1'});
  const standing = finding({id: 'review#2'});
  const suite = finding({
    challenger: 'stands',
    file: '',
    id: 'test-suite#1',
    outcome: 'scope-exceeded',
    source: SUITE_SOURCE,
  });

  expect(acceptableStopping([suite], [suite, standing])).toEqual([]);
  expect(
    acceptableStopping([suite, stopping], [suite, stopping, standing])
  ).toEqual([stopping, standing]);
});

/** An accepted park whose last commit still owes a suite. */
const acceptedWithOwedSuite = (): FakeEffects => {
  const effects = published(parked);

  seedAccepts(effects, HEAD, [1, 2]);
  effects.files.set(OWED_FILE, `${HEAD}\n`);

  return effects;
};

test('a run that a person’s accepts end still runs the owed suite first', async () => {
  const effects = acceptedWithOwedSuite();

  await rerunAcceptedPark(effects);

  expect(
    effects.runs.filter((call) => argvOf(call).includes('test:ci'))
  ).toHaveLength(1);
});

/** Makes every suite run fail until the returned function is called. */
const failSuite = (effects: FakeEffects): (() => void) => {
  const {runAsync} = effects;

  effects.runAsync = async (command, args, options) =>
    args.includes('test:ci') ? fail() : runAsync(command, args, options);

  return () => {
    effects.runAsync = runAsync;
  };
};

test('that run parks when the suite fails', async () => {
  const effects = acceptedWithOwedSuite();

  failSuite(effects);
  await expect(rerunAcceptedPark(effects)).rejects.toMatchObject({
    message: 'the full test suite fails',
    verdict: 'parked',
  });
});

/** Fails the suite of an accepted park's rerun, then publishes that park with `overrides`. */
const publishedSuiteFailure = async (
  overrides: Partial<AuditSummary> = {}
): Promise<FakeEffects> => {
  const effects = acceptedWithOwedSuite();
  const passSuite = failSuite(effects);
  const state = emptyAuditState();

  await expect(rerunAcceptedPark(effects, state)).rejects.toThrow(
    'the full test suite fails'
  );
  publishVerdict(
    contextFor(effects),
    summary({
      ...state,
      reason: 'the full test suite fails',
      verdict: 'parked',
      ...overrides,
    })
  );
  passSuite();

  return effects;
};

test('the accepts outlive that park, so the next run ends on them once the suite passes', async () => {
  const effects = await publishedSuiteFailure();

  // Nobody is asked again: the park lists no finding to accept.
  expect(stoppingFile(effects).findings).toEqual([]);
  expect(acceptedPark(acceptContext(effects), HEAD)).toHaveLength(2);

  const state = await rerunAcceptedPark(effects);

  expect(state.accepted).toHaveLength(2);
  expect(
    effects.runs.filter((call) => argvOf(call).includes('test:ci'))
  ).toHaveLength(1);
});

test.each<[string, Partial<AuditSummary>]>([
  [
    'also leaves a new Major open',
    {findings: [finding({file: 'src/new.ts', summary: 'a queue drops a job'})]},
  ],
  [
    'stopped on a Minor',
    {
      stoppingFindings: [
        finding({file: 'src/new.ts', severity: 'Minor', summary: 'a typo'}),
      ],
    },
  ],
  ['ends on a head a fix moved', {head: OTHER_HEAD}],
  ['did not start on the accepts', {accepted: []}],
])(
  'a rerun that %s replaces the park, so the next run audits again',
  async (_kind, overrides) => {
    const effects = await publishedSuiteFailure(overrides);

    expect(acceptedPark(acceptContext(effects), HEAD)).toBeUndefined();
  }
);
