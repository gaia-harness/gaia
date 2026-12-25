/** A failing full test suite and a person's accept: an accept never waives the suite. */
import {expect, test} from 'vitest';
import {acceptableStopping} from '../leftover-settle.js';
import {SUITE_SOURCE} from '../state.js';
import {owedFile} from '../suite-owed.js';
import {argvOf, fail} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {
  finding,
  parked,
  published,
  rerunAcceptedPark,
  seedAccepts,
} from './park-accept-world.js';
import {HEAD} from './publish-world.js';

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

test('that run parks when the suite fails', async () => {
  const effects = acceptedWithOwedSuite();
  const {runAsync} = effects;

  effects.runAsync = async (command, args, options) =>
    args.includes('test:ci') ? fail() : runAsync(command, args, options);

  await expect(rerunAcceptedPark(effects)).rejects.toMatchObject({
    message: 'the full test suite fails',
    verdict: 'parked',
  });
});
