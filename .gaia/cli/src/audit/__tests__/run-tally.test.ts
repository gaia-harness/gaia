import {describe, expect, test} from 'vitest';
import path from 'node:path';
import {recordDirectory} from '../record.js';
import type {RunEntry} from '../run-record.js';
import {runsLines} from '../run-tally.js';
import {fakeEffects, ok} from './fake-effects.js';

const HEAD = 'a'.repeat(40);

const START = Date.parse('2026-12-06T00:00:00Z');

const at = (minutes: number): string =>
  new Date(START + minutes * 60_000).toISOString();

// A clean 10-minute default run of pull request 12 that waited for no CI.
const entry = (
  startMinute: number,
  overrides: Partial<RunEntry> = {}
): RunEntry => ({
  audit: 'default',
  audit_folder: `/audit/${startMinute}`,
  ci_before: [
    {completed_at: at(startMinute - 1), started_at: at(startMinute - 5)},
  ],
  ci_wait_seconds: 0,
  cost_usd: 2,
  ended_at: at(startMinute + 10),
  head: HEAD,
  is_every_stage_run: true,
  pr: 12,
  requested_audit: 'default',
  route: 'default',
  schema: 1,
  started_at: at(startMinute),
  tier: 'full',
  verdict: 'clean',
  wall_seconds: 600,
  ...overrides,
});

const olderRecord = (overrides: object = {}): object => ({
  audit_folder: '/audit/older',
  cost_usd: 3,
  head: 'c'.repeat(40),
  pr: 12,
  route: 'default',
  tier: 'full',
  verdict: 'parked',
  wall_seconds: 300,
  written_at: at(-60),
  ...overrides,
});

// What `gaia audit runs --pr 12` prints over these entries and verdict records.
const linesOf = (
  entries: readonly RunEntry[],
  olderRecords: readonly object[] = []
): string[] => {
  const files = olderRecords.map(
    (record, index) => [`record-${index}.json`, record] as const
  );
  const effects = fakeEffects({
    onRun: (call) =>
      call.command === 'ls' ?
        ok(files.map(([name]) => name).join('\n'))
      : undefined,
  });
  const folder = recordDirectory('/main');

  effects.files.set(
    path.join(folder, 'runs.jsonl'),
    entries.map((row) => `${JSON.stringify(row)}\n`).join('')
  );

  for (const [name, record] of files) {
    effects.files.set(path.join(folder, name), JSON.stringify(record));
  }

  return runsLines({effects, mainRoot: '/main'}, 12);
};

describe('the tally', () => {
  const label = 'Runs on this pull request, on this machine:';

  test.each<[string, RunEntry[], object[], string]>([
    ['no run', [entry(0, {pr: 13})], [], `${label} none recorded`],
    [
      'a run with no cost',
      [entry(0), entry(20, {cost_usd: undefined})],
      [],
      `${label} 2 (0 not clean), at least $2.00, 20m00s`,
    ],
    [
      'a run with no time',
      [entry(0), entry(20, {wall_seconds: undefined})],
      [],
      `${label} 2 (0 not clean), $4.00, at least 10m00s`,
    ],
    [
      'a cost that is a minimum',
      [entry(0, {has_unpriced: true})],
      [],
      `${label} 1 (0 not clean), at least $2.00, 10m00s`,
    ],
    [
      'an older verdict record, and one of a run that has an entry',
      [entry(0)],
      [olderRecord(), olderRecord({audit_folder: '/audit/0'})],
      `${label} 2 (1 not clean), at least $5.00, at least 15m00s`,
    ],
  ])('%s', (_title, entries, older, line) => {
    expect(linesOf(entries, older)[0]).toBe(line);
  });
});

describe('the table of runs', () => {
  test('has a row for each run, and says what its entry does not hold', () => {
    expect(
      linesOf([
        entry(0, {
          ci_wait_seconds: 1500,
          findings: {fixed: 4, left: 2, raised: 7},
          stopped_on_findings: true,
          verdict: 'parked',
          wall_seconds: 2400,
        }),
        entry(55, {ci_wait_seconds: undefined, verdict: 'interrupted'}),
        entry(70, {
          cost_usd: undefined,
          ended_at: undefined,
          verdict: 'interrupted',
          wall_seconds: undefined,
        }),
      ]).filter((line) => /^\| \d/.test(line))
    ).toEqual([
      '| 1 | parked on findings | 7 | 4 | 2 | $2.00 | 40m00s | 15m00s |',
      '| 2 | interrupted | not known | not known | not known | $2.00 | 10m00s | not known |',
      '| 3 | no recorded end | not known | not known | not known | not recorded | not known | not known |',
    ]);
  });
});

describe('the time to the clean verdict', () => {
  const label = "From the first run's start to the clean verdict:";
  const parked = entry(0, {ci_wait_seconds: 120, verdict: 'parked'});

  test.each<[string, RunEntry[], string | undefined]>([
    [
      'leaves out the CI wait before the second run and inside the first',
      [
        parked,
        entry(55, {
          ci_before: [
            {completed_at: at(35), started_at: at(30)},
            {completed_at: at(50), started_at: at(45)},
          ],
        }),
      ],
      `${label} 1h05m; 53m00s without the CI wait`,
    ],
    [
      'counts no CI wait twice for a rerun on the same head',
      [parked, entry(15, {ci_before: parked.ci_before})],
      `${label} 25m00s; 23m00s without the CI wait`,
    ],
    [
      'says when a CI wait is not known',
      [parked, entry(55, {ci_before: undefined})],
      `${label} 1h05m; the CI wait is not known`,
    ],
    [
      'is absent while the last run is not clean',
      [entry(0), entry(20, {verdict: 'parked'})],
      undefined,
    ],
  ])('%s', (_title, entries, line) => {
    expect(linesOf(entries).find((text) => text.startsWith(label))).toBe(line);
  });
});

describe('the estimate', () => {
  // One run for each cost, a minute of wall time for each dollar, every one on
  // another pull request.
  const runsCosting = (
    costs: readonly number[],
    overrides: Partial<RunEntry> = {}
  ): RunEntry[] =>
    costs.map((cost, index) =>
      entry(index * 20, {
        audit_folder: `/audit/${overrides.requested_audit ?? 'default'}/${index}`,
        cost_usd: cost,
        pr: index + 100,
        wall_seconds: cost * 60,
        ...overrides,
      })
    );

  test('is the median and middle half of the past full runs of the same audit, older records included', () => {
    expect(
      linesOf(
        [
          ...runsCosting([1, 2, 3]),
          // A default audit that escalated is still one.
          ...runsCosting([9], {
            audit: 'specialist',
            audit_folder: '/audit/escalated',
            route: 'specialist',
          }),
          ...runsCosting([50, 60, 70, 80], {
            requested_audit: 'specialist',
            route: 'light',
          }),
        ],
        [olderRecord({cost_usd: 4, verdict: 'clean', wall_seconds: 240})]
      ).slice(-2)
    ).toEqual([
      'Next default audit, median of 5 past full runs: $3.00 (middle half $2.00 to $4.00), 3m00s (middle half 2m00s to 4m00s)',
      'Next specialist audit: no estimate yet (4 of the 5 past full runs it needs)',
    ]);
  });

  test.each<[string, Partial<RunEntry>]>([
    ['was interrupted', {verdict: 'interrupted'}],
    ['read only what changed', {tier: 'delta'}],
    ['names no tier', {tier: undefined}],
    ['called no model', {cost_usd: 0}],
    ['has a cost that is a minimum', {has_unpriced: true}],
    ['has no time', {wall_seconds: undefined}],
    ['cut a stage short', {is_every_stage_run: false, verdict: 'parked'}],
    ['does not say every stage ran', {is_every_stage_run: undefined}],
  ])('leaves out a run that %s', (_title, overrides) => {
    expect(
      linesOf([...runsCosting([1, 2, 3, 4]), entry(200, overrides)])
    ).toContain(
      'Next default audit: no estimate yet (4 of the 5 past full runs it needs)'
    );
  });

  test.each([
    ['stopped before its route', {route: 'none'}],
    ['was a rerun on accepts', {accepted: [{id: 'review#1', reason: 'kept'}]}],
    ['may have stopped partway', {verdict: 'parked'}],
  ])('leaves out an older record whose run %s', (_title, overrides) => {
    expect(
      linesOf(runsCosting([1, 2, 3, 4]), [
        olderRecord({verdict: 'clean', ...overrides}),
      ])
    ).toContain(
      'Next default audit: no estimate yet (4 of the 5 past full runs it needs)'
    );
  });

  // Older drivers ran an audit called `loop`; no run can be asked for one now.
  test('counts a loop run in the pull request’s tally, and offers no estimate for another', () => {
    const lines = linesOf([
      entry(0, {audit: 'loop', requested_audit: 'loop', route: 'loop'}),
      entry(1),
    ]);

    expect(lines[0]).toBe(linesOf([entry(0), entry(1)])[0]);
    expect(lines.join('\n')).not.toContain('Next loop audit');
  });

  test('counts an older loop record that no history entry holds', () => {
    expect(
      linesOf([], [olderRecord({route: 'loop', verdict: 'clean'})])[0]
    ).toBe(linesOf([], [olderRecord({verdict: 'clean'})])[0]);
  });
});
