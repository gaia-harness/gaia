import {describe, expect, test} from 'vitest';
import {FALLBACK_PARK_DETAIL} from '../park.js';
import {publishVerdict} from '../publish.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import {contextFor, HEAD, isGh, parkDetail, summary} from './publish-world.js';

const RECORD = `/main/.gaia/local/protected/audit/record-${HEAD}.json`;

const isStatus = (call: RunCall): boolean =>
  call.args.includes('context=GAIA-Audit');

// A scan of the park detail alone: the summary comment's scan reads the
// marker-led comment body.
const isDetailScan = (call: RunCall): boolean => {
  const argv = argvOf(call);

  return (
    argv[1]?.endsWith('machine-local-ref-lib.sh') === true &&
    !(call.options?.input ?? '').startsWith('<!--')
  );
};

const github =
  (
    extra: (call: RunCall) => ReturnType<typeof ok> | undefined = () =>
      undefined
  ) =>
  (call: RunCall) => {
    const answer = extra(call);

    if (answer !== undefined) return answer;

    if (isGh(call, 'repo', 'view')) return ok('o/r\n');

    if (isGh(call, 'pr', 'view') && call.args.includes('headRefOid')) {
      return ok(`${HEAD}\n`);
    }

    return undefined;
  };

const recordVerdict = (effects: FakeEffects): string | undefined =>
  (JSON.parse(effects.files.get(RECORD) ?? '{}') as {verdict?: string}).verdict;

describe('a clean record is written only once publish has landed', () => {
  test.each<[string, (call: RunCall) => boolean, string]>([
    [
      'the summary comment',
      (call) => call.args.some((a) => a.startsWith('body=@')),
      'posting the summary comment failed',
    ],
    ['the GAIA-Audit status', isStatus, 'posting GAIA-Audit failed'],
    ['gh pr ready', (call) => isGh(call, 'pr', 'ready'), 'gh pr ready failed'],
  ])(
    'a failure posting %s leaves a parked record',
    (_step, failing, message) => {
      const effects = fakeEffects({
        onRun: github((call) => (failing(call) ? fail('', 1) : undefined)),
      });

      expect(() => publishVerdict(contextFor(effects), summary())).toThrow(
        message
      );
      expect(recordVerdict(effects)).toBe('parked');
    }
  );

  test('an earlier clean record for the head is replaced while publish runs', () => {
    const effects = fakeEffects({
      onRun: github((call) => (isStatus(call) ? fail('', 1) : undefined)),
    });

    effects.files.set(RECORD, JSON.stringify({verdict: 'clean'}));

    expect(() => publishVerdict(contextFor(effects), summary())).toThrow(
      'posting GAIA-Audit failed'
    );
    expect(recordVerdict(effects)).toBe('parked');
  });

  test('a publish that lands writes the clean record', () => {
    const effects = fakeEffects({onRun: github()});

    publishVerdict(contextFor(effects), summary());

    expect(recordVerdict(effects)).toBe('clean');
  });
});

describe('the park detail is checked before the failure status posts', () => {
  test('the scan runs before the status', () => {
    const effects = fakeEffects({onRun: github()});

    publishVerdict(
      contextFor(effects),
      summary({reason: 'a confirmed Major was left open', verdict: 'parked'})
    );

    const scanAt = effects.runs.findIndex(isDetailScan);
    const statusAt = effects.runs.findIndex(isStatus);

    expect(scanAt).toBeGreaterThanOrEqual(0);
    expect(scanAt).toBeLessThan(statusAt);
  });

  test.each([
    ['a detail the scan flags', 1],
    ['a scan that cannot run', 2],
    ['a scan past its deadline', 124],
  ])('%s parks with the fixed detail', (_title, exitCode) => {
    const effects = fakeEffects({
      onRun: github((call) =>
        isDetailScan(call) ? fail('line 1: x', exitCode) : undefined
      ),
    });

    publishVerdict(
      contextFor(effects),
      summary({reason: 'see the run folder', verdict: 'parked'})
    );

    expect(parkDetail(effects)).toBe(FALLBACK_PARK_DETAIL);
    expect(effects.runs.some(isStatus)).toBe(true);
  });

  test('a detail the scan passes is handed to the park unchanged', () => {
    const effects = fakeEffects({onRun: github()});

    publishVerdict(
      contextFor(effects),
      summary({reason: 'a confirmed Major was left open', verdict: 'parked'})
    );

    expect(parkDetail(effects)).toBe('a confirmed Major was left open');
  });
});
