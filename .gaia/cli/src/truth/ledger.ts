/**
 * What the sweep remembers between runs: one row per judged claim, and which
 * of those rows the next run judges again.
 */
import type {Effects} from '../audit/effects.js';
import {hashLines, isSearchUnchanged, isSpanUnchanged} from './evidence.js';
import type {StoredEvidence} from './evidence.js';
import {groupBy} from './group-by.js';
import {sample, seededRandom} from './random.js';
import {areaOf} from './scope.js';
import type {Area} from './scope.js';
import type {Tree} from './tree.js';
import type {Claim, FixAction} from './types.js';

/** The one shape of a ledger row. */
export type LedgerRow = Omit<Claim, 'id'> &
  StoredEvidence & {
    area: Area;
    /** What judging this claim cost, its share of every batch it was in. */
    costUsd: number;
    /** How a confirmed false was fixed; absent while it stands. */
    fix?: FixAction;
    judges: string[];
    /** The claim's own line, so a moved line is told from a changed one. */
    lineHash: string;
    sha: string;
    verdict: 'false' | 'true' | 'unsure';
  };

/** A row with its place at a later commit. */
export type LocatedRow = {
  /** Whether some line of the file is still the claim's own. */
  isFound: boolean;
  row: LedgerRow;
};

export type Range = {end: number; path: string; start: number};

export type Recheck = {row: LedgerRow; why: RecheckReason};

type JudgedClaim = Pick<
  LedgerRow,
  'costUsd' | 'fix' | 'judges' | 'sha' | 'verdict'
> & {claim: Claim; evidence: StoredEvidence};

type RecheckReason =
  'citation' | 'false' | 'line' | 'no-evidence' | 'sample' | 'search';

export const lineHashAt = (tree: Tree, path: string, line: number): string =>
  hashLines([tree.lines(path)?.[line - 1] ?? '']);

export const toLedgerRow = (
  tree: Tree,
  {claim: {id: _id, ...claim}, evidence, ...judged}: JudgedClaim
): LedgerRow => ({
  ...claim,
  ...evidence,
  ...judged,
  area: areaOf(claim.stratum),
  lineHash: lineHashAt(tree, claim.path, claim.line),
});

/** Where each renamed file went between two commits. */
export const renamesSince = (
  effects: Effects,
  {from, root, to}: {from: string; root: string; to: string}
): Map<string, string> => {
  const {exitCode, stderr, stdout} = effects.run('git', [
    '-C',
    root,
    'diff',
    '--no-ext-diff',
    '--name-status',
    '-z',
    '-M',
    '--diff-filter=R',
    from,
    to,
  ]);

  // "Nothing renamed" would drop the rows of every renamed file.
  if (exitCode !== 0) throw new Error(`cannot diff ${from}: ${stderr.trim()}`);

  const fields = stdout.split('\0');
  const renames = new Map<string, string>();

  for (let index = 0; index + 2 < fields.length; index += 3) {
    renames.set(fields[index + 1]!, fields[index + 2]!);
  }

  return renames;
};

/** The numbers each line of the file stands at, by the line's hash. */
const lineNumbersByHash = (tree: Tree, path: string): Map<string, number[]> => {
  const hashes = (tree.lines(path) ?? []).map((line, index) => ({
    hash: hashLines([line]),
    number: index + 1,
  }));

  return new Map(
    [...groupBy(hashes, ({hash}) => hash)].map(([hash, held]) => [
      hash,
      held.map(({number}) => number),
    ])
  );
};

/** Where a line stands now: of several equal lines, the one nearest its old place. */
const nearestTo = (
  line: number,
  numbers: readonly number[] = []
): number | undefined =>
  numbers.toSorted((a, b) => Math.abs(a - line) - Math.abs(b - line))[0];

const reasonFor = (tree: Tree, row: LedgerRow): RecheckReason | undefined => {
  if (row.verdict === 'false') return 'false';
  if (row.verdict === 'unsure') return 'no-evidence';
  if (row.citations.length + row.searches.length === 0) return 'no-evidence';

  if (row.citations.some((cited) => !isSpanUnchanged(tree, cited))) {
    return 'citation';
  }

  return row.searches.every((search) => isSearchUnchanged(tree, search)) ?
      undefined
    : 'search';
};

/**
 * Each row at the paths and line it has at `tree`'s commit, so the next run
 * needs only the renames since that one. `isFound` is false when no line of the
 * file is the claim's own any more.
 */
export const relocateRows = ({
  effects,
  from,
  rows,
  sha,
  tree,
}: {
  effects: Effects;
  /** The commit the ledger was last written at, where every row's paths hold. */
  from: string;
  rows: readonly LedgerRow[];
  sha: string;
  tree: Tree;
}): LocatedRow[] => {
  const renames = renamesSince(effects, {from, root: tree.root, to: sha});
  const nowAt = (path: string): string => renames.get(path) ?? path;
  const lineNumbers = new Map<string, Map<string, number[]>>();

  return rows.map((old) => {
    const path = nowAt(old.path);
    const numbers = lineNumbers.get(path) ?? lineNumbersByHash(tree, path);

    lineNumbers.set(path, numbers);

    const line = nearestTo(old.line, numbers.get(old.lineHash));

    return {
      isFound: line !== undefined,
      row: {
        ...old,
        citations: old.citations.map((cited) => ({
          ...cited,
          path: nowAt(cited.path),
        })),
        line: line ?? old.line,
        path,
      },
    };
  });
};

/** Splits the ledger into rows that stand and rows to judge again, at `tree`'s commit. */
export const selectRecheck = ({
  effects,
  from,
  rows,
  sampleSize,
  seed,
  sha,
  tree,
}: {
  effects: Effects;
  /** The commit the ledger was last written at, where every row's paths hold. */
  from: string;
  rows: readonly LedgerRow[];
  sampleSize: number;
  seed: number;
  sha: string;
  tree: Tree;
}): {kept: LedgerRow[]; recheck: Recheck[]} => {
  const skipped: LedgerRow[] = [];
  const recheck: Recheck[] = [];

  for (const {isFound, row} of relocateRows({
    effects,
    from,
    rows,
    sha,
    tree,
  })) {
    const why = isFound ? reasonFor(tree, row) : 'line';

    if (why === undefined) skipped.push(row);
    else recheck.push({row, why});
  }

  const drawn = new Set(sample(skipped, sampleSize, seededRandom(seed)));

  return {
    kept: skipped.filter((row) => !drawn.has(row)),
    recheck: [
      ...recheck,
      ...[...drawn].map((row) => ({row, why: 'sample' as const})),
    ],
  };
};

/** The line ranges added or changed between two commits, in the newer file's numbering. */
export const changedRanges = (
  effects: Effects,
  {from, root, to}: {from: string; root: string; to: string}
): Range[] => {
  const {exitCode, stderr, stdout} = effects.run('git', [
    '-C',
    root,
    '-c',
    'core.quotepath=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    // The user's git settings can drop or rename these.
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '-U0',
    '-M',
    from,
    to,
  ]);

  // An empty diff here would read as "nothing to judge".
  if (exitCode !== 0) throw new Error(`cannot diff ${from}: ${stderr.trim()}`);

  const ranges: Range[] = [];
  let path = '';
  let isInHunk = false;

  for (const line of stdout.split('\n')) {
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);

    if (line.startsWith('diff --git ')) isInHunk = false;

    if (hunk !== null) {
      const start = Number(hunk[1]);
      const length = Number(hunk[2] ?? 1);

      isInHunk = true;
      if (length > 0) ranges.push({end: start + length - 1, path, start});
    } else if (!isInHunk && line.startsWith('+++ b/')) {
      // Git ends a name holding a space with a tab.
      path = line.slice('+++ b/'.length).replace(/\t$/, '');
    }
  }

  return ranges;
};
