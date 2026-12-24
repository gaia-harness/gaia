import {describe, expect, test} from 'vitest';
import {acceptedPark, isAcceptedFinding, numberStopping} from '../accept.js';
import type {StoppingFinding} from '../accept.js';
import type {Finding} from '../state.js';
import {fakeEffects} from './fake-effects.js';
import {
  acceptContext,
  BASE,
  finding,
  OTHER_HEAD,
  parked,
  published,
  RECORDS,
  seedAccepts,
  STOPPING,
  stoppingFile,
} from './park-accept-world.js';
import {HEAD} from './publish-world.js';

describe('accepts', () => {
  test('clear the parked head only once every stopping finding is accepted', () => {
    const effects = published(parked);

    seedAccepts(effects, HEAD, [2]);
    expect(acceptedPark(acceptContext(effects), HEAD)).toBeUndefined();

    seedAccepts(effects, HEAD, [2, 1]);
    expect(
      acceptedPark(acceptContext(effects), HEAD)?.map(({reason}) => reason)
    ).toEqual(['reason 1', 'reason 2']);
    expect(acceptedPark(acceptContext(effects), OTHER_HEAD)).toBeUndefined();
  });

  test('of every finding a requirement-conflict park stopped on clear nothing, so the whole flow runs again', () => {
    const effects = published({
      isConflictPark: true,
      reason: 'the Major finding review#1 conflicts with a stated requirement',
      stoppingFindings: [finding({challenger: 'requirement-conflict'})],
      verdict: 'parked',
    });

    const [conflict] = stoppingFile(effects).findings;

    effects.files.set(
      `${RECORDS}/accept-${HEAD}.json`,
      JSON.stringify({
        accepted: [
          {at: '2026-12-08T00:00:00Z', finding: conflict, reason: 'intended'},
        ],
        head: HEAD,
        pr: 12,
        schema: 1,
      })
    );

    expect(conflict).toBeDefined();
    expect(acceptedPark(acceptContext(effects), HEAD)).toBeUndefined();
  });

  test.each<[string, Partial<StoppingFinding>, boolean]>([
    ['the same id, file and summary', {}, true],
    ['the same number, file and summary, another id', {id: 'review#9'}, false],
    [
      'the same number, id and summary, another file',
      {file: 'src/z.ts'},
      false,
    ],
    [
      'the same number, id and file, another summary',
      {summary: 'the writer drops the last row'},
      false,
    ],
  ])(
    'an accept of a finding with %j clears the stopping finding only on a full match',
    (_case, differences, isCleared) => {
      const effects = fakeEffects();
      const stopping = numberStopping([finding({})]);

      effects.files.set(
        STOPPING,
        JSON.stringify({
          base: BASE,
          findings: stopping,
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );
      effects.files.set(
        `${RECORDS}/accept-${HEAD}.json`,
        JSON.stringify({
          accepted: [
            {
              at: '2026-12-08T00:00:00Z',
              finding: {...stopping[0], ...differences},
              reason: 'by design',
            },
          ],
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      expect(acceptedPark(acceptContext(effects), HEAD)).toEqual(
        isCleared ?
          [
            {
              at: '2026-12-08T00:00:00Z',
              finding: stopping[0],
              head: HEAD,
              impact: finding({}).failureScenario,
              reason: 'by design',
            },
          ]
        : undefined
      );
      expect(effects.runs).toEqual([]);
    }
  );

  // Each case is the finding as it stands now, against an accept of a Major.
  test.each<[string, Partial<Finding>, Partial<Finding>, boolean]>([
    ['src/a.ts, same summary, Major', {}, {}, true],
    ['src/a.ts, same summary, Minor', {}, {severity: 'Minor'}, true],
    ['src/a.ts, same summary, Critical', {}, {severity: 'Critical'}, false],
    ['src/z.ts, same summary, Major', {}, {file: 'src/z.ts'}, false],
    ['no file against src/a.ts, same id', {}, {file: ''}, false],
    [
      'src/a.ts against no file, same id',
      {file: ''},
      {file: 'src/a.ts'},
      false,
    ],
    [
      'src/a.ts, another summary, Major',
      {},
      {summary: 'the writer drops the last row'},
      false,
    ],
    ['no file, same summary, id review#1', {file: ''}, {}, true],
    ['no file, same summary, id review#9', {file: ''}, {id: 'review#9'}, false],
    [
      'no file, another summary, id review#1',
      {file: ''},
      {summary: 'the writer drops the last row'},
      false,
    ],
    [
      'no file, same summary, id review#1, Critical',
      {file: ''},
      {severity: 'Critical'},
      false,
    ],
  ])(
    'an accept settles only its own file and summary at no higher severity, and its id with no file: %s',
    (_case, accepted, now, isSettled) => {
      const effects = fakeEffects();
      const current = finding({...accepted, ...now});
      const accepts = numberStopping([finding(accepted)]).map((held) => ({
        finding: held,
        reason: 'by design',
      }));

      expect(isAcceptedFinding(accepts, current)).toBe(isSettled);

      // The park that stopped on the finding as it stands now agrees.
      effects.files.set(
        STOPPING,
        JSON.stringify({
          base: BASE,
          findings: numberStopping([current]),
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );
      effects.files.set(
        `${RECORDS}/accept-${HEAD}.json`,
        JSON.stringify({
          accepted: accepts.map((accept) => ({
            at: '2026-12-08T00:00:00Z',
            ...accept,
          })),
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      expect(acceptedPark(acceptContext(effects), HEAD) !== undefined).toBe(
        isSettled
      );
    }
  );
});
