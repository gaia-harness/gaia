import {afterEach, describe, expect, test, vi} from 'vitest';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {AttributedEntry, ResidueKey} from '../attribution.js';
import {readCursor} from '../cache.js';
import {computeCandidates} from '../compute-candidates.js';
import type {CandidateInputPr} from '../compute-candidates.js';
import {run as runCursor} from '../cursor-cmd.js';
import type {ResolvedCandidate} from '../resolve.js';
import {run as runTally} from '../tally.js';
import {encodeToken} from '../token.js';

const entry = (
  key: Partial<ResidueKey>,
  disposition: AttributedEntry['disposition'] = 'accept'
): AttributedEntry => {
  const full: ResidueKey = {
    class: 'holistic/unclassified',
    line: 1,
    path: 'app/x.ts',
    version: 'v1',
    ...key,
  };

  return {
    disposition,
    failure_mode: 'a failure mode',
    key: full,
    raw_key: `v1 class=${full.class} path=${full.path} line=${full.line}`,
    unit_start_line: 1,
  };
};

const pr = (
  number: number,
  mergedAt: string,
  entries: AttributedEntry[]
): CandidateInputPr => ({
  attribution: {entries, keyless: [], keyless_count: 0, malformed: []},
  headRefOid: 'sha',
  mergedAt,
  number,
});

const baseArgs = {
  cap: 10,
  issues: [],
  keepWindowDays: 14,
  now: new Date('2026-03-01T00:00:00Z'),
  resolve: (): ResolvedCandidate => ({
    resolution: 'unresolved',
    resolved_line_text: '',
  }),
  storeRecords: [],
  suppressionMode: 'content-bound' as const,
};

const pathsOf = (result: ReturnType<typeof computeCandidates>): string[] =>
  result.candidates.map((candidate) => candidate.path);

describe('the due-group cursor', () => {
  // On 2026-03-01 both are due; when the cursor was written on 2026-02-05,
  // app/aged.ts (merged 2026-01-10) was not yet 30 days old.
  const corpus = [
    pr(1, '2026-01-01T00:00:00Z', [entry({path: 'app/offered.ts'})]),
    pr(2, '2026-01-10T00:00:00Z', [entry({path: 'app/aged.ts'})]),
    pr(3, '2026-01-20T00:00:00Z', [entry({path: 'app/cursor.ts'}, 'defer')]),
  ];
  const cursor = {line: 1, path: 'app/cursor.ts', pr_number: 3};

  test('a candidate that came due behind a cursor in the due group is offered', () => {
    const result = computeCandidates({
      ...baseArgs,
      cursor: {...cursor, written_at: '2026-02-05T00:00:00Z'},
      prs: corpus,
    });

    expect(pathsOf(result)).toEqual(['app/aged.ts']);
  });

  test('a cursor written before it recorded its time still skips the due candidates ahead of it', () => {
    const result = computeCandidates({...baseArgs, cursor, prs: corpus});

    expect(pathsOf(result)).toEqual([]);
  });
});

describe('held candidates', () => {
  const sharedCoordinate = [
    pr(1, '2026-01-01T00:00:00Z', [
      entry({class: 'a/first'}),
      entry({class: 'b/second'}),
    ]),
  ];

  test('holding one row never hides another on the same pull request, path and line', () => {
    const first = computeCandidates({
      ...baseArgs,
      cursor: null,
      prs: sharedCoordinate,
    });
    const held = first.candidates[0]?.hold_token as string;
    const result = computeCandidates({
      ...baseArgs,
      cursor: null,
      excludeTokens: new Set([held]),
      prs: sharedCoordinate,
    });

    expect(result.candidates.map((candidate) => candidate.class)).toEqual([
      'b/second',
    ]);
  });

  test('a held due candidate leaves the unheld due count but stays in the aged count', () => {
    const corpus = [
      pr(1, '2026-01-01T00:00:00Z', [entry({path: 'app/held.ts'})]),
      pr(2, '2026-02-25T00:00:00Z', [entry({path: 'app/newer.ts'})]),
    ];
    const held = computeCandidates({...baseArgs, cursor: null, prs: corpus})
      .candidates[0]?.hold_token as string;
    const result = computeCandidates({
      ...baseArgs,
      cursor: null,
      excludeTokens: new Set([held]),
      prs: corpus,
    });

    expect(result.aged_candidate_count).toBe(1);
    expect(result.unheld_aged_count).toBe(0);
    expect(pathsOf(result)).toEqual(['app/newer.ts']);
  });
});

test('holding one of two rows with the same key keeps the other', () => {
  const corpus = [
    pr(1, '2026-01-01T00:00:00Z', [
      {...entry({}), failure_mode: 'first defect'},
      {...entry({}), failure_mode: 'second defect', unit_start_line: 9},
    ]),
  ];
  const args = {...baseArgs, cursor: null, prs: corpus};
  const held = computeCandidates(args).candidates[0]?.hold_token as string;

  expect(
    computeCandidates({
      ...args,
      excludeTokens: new Set([held]),
    }).candidates.map((candidate) => candidate.failure_mode)
  ).toEqual(['second defect']);
});

const keyComment = (className: string): string =>
  `<!-- gaia-debt-key: v1 class=${className} path=app/x.ts line=1 -->`;

const tallyClasses = (root: string, argv: string[]): string[] => {
  const lines: string[] = [];

  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    lines.push(String(chunk));

    return true;
  });
  runTally(argv, {cwd: root, env: {GAIA_RESIDUE_FIXTURE_DIR: root}});
  vi.restoreAllMocks();

  const emit = JSON.parse(lines.at(-1) ?? '{}') as {
    candidates: {class: string; hold_token: string}[];
  };

  return emit.candidates.map(
    (candidate) => `${candidate.class} ${candidate.hold_token}`
  );
};

describe('the CLI', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();

    for (const dir of dirs.splice(0))
      rmSync(dir, {force: true, recursive: true});
  });

  const makeRoot = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gaia-residue-holds-'));
    const body = `## Accepted residuals (recorded, not fixed)\n\n- one ${keyComment('a/first')}\n- two ${keyComment('b/second')}\n`;

    dirs.push(dir);
    writeFileSync(path.join(dir, 'issues.json'), '[]');
    writeFileSync(path.join(dir, 'blobs.json'), '{}');
    writeFileSync(
      path.join(dir, 'prs.json'),
      JSON.stringify([
        {body, headRefOid: 'sha', mergedAt: '2026-01-01T00:00:00Z', number: 1},
      ])
    );

    return dir;
  };

  test('--exclude-token takes a hold_token and holds only its own row', () => {
    const root = makeRoot();
    const [first] = tallyClasses(root, []);
    const held = first?.split(' ', 2)[1] as string;

    expect(
      tallyClasses(root, ['--exclude-token', held]).map(
        (row) => row.split(' ', 1)[0]
      )
    ).toEqual(['b/second']);
  });

  test('--exclude-token still takes a cursor_token a run saved before hold tokens', () => {
    const root = makeRoot();
    const legacy = encodeToken({line: 1, path: 'app/x.ts', pr_number: 1});

    expect(tallyClasses(root, ['--exclude-token', legacy])).toEqual([]);
  });

  test('residue-cursor advance records when it was written', () => {
    const root = makeRoot();
    const token = encodeToken({line: 1, path: 'app/x.ts', pr_number: 1});

    runCursor(['advance', '--token', token], {
      cwd: root,
      now: () => new Date('2026-02-05T00:00:00Z'),
    });

    expect(readCursor(root)).toEqual({
      line: 1,
      path: 'app/x.ts',
      pr_number: 1,
      written_at: '2026-02-05T00:00:00.000Z',
    });
  });

  test('a cursor file written without its time still reads', () => {
    const root = makeRoot();
    const cursorFile = path.join(
      root,
      '.gaia',
      'local',
      'cache',
      'residual-cursor.json'
    );
    const token = encodeToken({line: 1, path: 'app/x.ts', pr_number: 1});

    runCursor(['advance', '--token', token], {cwd: root});
    writeFileSync(
      cursorFile,
      JSON.stringify({line: 1, path: 'app/x.ts', pr_number: 1})
    );

    expect(readCursor(root)).toEqual(
      JSON.parse(readFileSync(cursorFile, 'utf8'))
    );
  });
});
