/** What a branch gives the check to judge: its new text, and the recorded claims it put in doubt. */
import type {Effects} from '../audit/effects.js';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import {findGoneNames} from './check-names.js';
import type {GoneName, Trees} from './check-names.js';
import {readClaimLedger, readLedgerHead} from './ledger-store.js';
import {
  changedRanges,
  relocateRows,
  renamesSince,
  selectRecheck,
} from './ledger.js';
import type {LedgerRow} from './ledger.js';
import type {StartPlan} from './run-record.js';
import {chunksOf, claimAgain, splitRows} from './start.js';
import type {Chunk} from './types.js';
import {git} from './worktrees.js';

export type Commits = {base: string; head: string};

/** What the check knows before any model call. */
export type Selection = {
  goneNames: GoneName[];
  /** Absent when this machine holds no usable claim ledger. */
  records?: {
    /** The commit of the last finished sweep. */
    commit: string;
    /** Records the branch's files touch that were not standing as true at the merge base. */
    staleCount: number;
    /** Records that still had their line at the merge base. */
    standingCount: number;
    totalCount: number;
  };
};

/** Whether a changed file can alter what a search over `scope` finds. */
const canReach =
  (changed: readonly string[]) =>
  (scope: string): boolean => {
    const folder = scope.replace(/^\.\//, '').replace(/\/$/, '');

    // Git reads these as a pattern, or as the whole tree.
    return (
      ['', '.'].includes(folder) ||
      /[*:?[\\]/.test(folder) ||
      changed.some((file) => file === folder || file.startsWith(`${folder}/`))
    );
  };

const isTouchedBy = (
  changed: readonly string[]
): ((row: LedgerRow) => boolean) => {
  const files = new Set(changed);
  const isReached = canReach(changed);

  return ({citations, path, searches}) =>
    files.has(path) ||
    citations.some((cited) => files.has(cited.path)) ||
    searches.some(({paths}) => paths.some((scope) => isReached(scope)));
};

const hasCommit = (effects: Effects, root: string, commit: string): boolean =>
  effects.run('git', ['-C', root, 'cat-file', '-e', `${commit}^{commit}`])
    .exitCode === 0;

/**
 * The recorded claims whose evidence held at the merge base and does not hold
 * at the branch's head. One that was stale before is not this branch's doing.
 */
const selectRecords = (
  effects: Effects,
  mainRoot: string,
  {
    changed,
    commits,
    extract,
    trees,
  }: {
    changed: readonly string[];
    commits: Commits;
    extract: readonly Chunk[];
    trees: Trees;
  }
): {doubted: LedgerRow[]; records?: NonNullable<Selection['records']>} => {
  const ledger = readLedgerHead(effects, mainRoot);

  if (ledger === undefined || !hasCommit(effects, mainRoot, ledger.commit)) {
    return {doubted: []};
  }

  const all = readClaimLedger(effects, mainRoot);
  const standing = relocateRows({
    effects,
    from: ledger.commit,
    rows: all,
    sha: commits.base,
    tree: trees.base,
  }).flatMap(({isFound, row}) => (isFound ? [row] : []));
  const isReached = canReach(changed);
  const span = {effects, from: commits.base, sampleSize: 0, seed: 0};
  const atBase = selectRecheck({
    ...span,
    rows: standing.filter(isTouchedBy(changed)),
    sha: commits.base,
    tree: trees.base,
  });
  const {recheck} = splitRows({
    ...span,
    extract,
    rows: atBase.kept,
    sha: commits.head,
    tree: {
      ...trees.head,
      // The base just answered a search that no changed file can alter.
      search: (search) =>
        (search.paths.some((scope) => isReached(scope)) ?
          trees.head
        : trees.base
        ).search(search),
    },
  });

  return {
    doubted: recheck.map(({row}) => row),
    records: {
      commit: ledger.commit,
      staleCount: atBase.recheck.length,
      standingCount: standing.length,
      totalCount: all.length,
    },
  };
};

/** Every file the branch changed, a renamed one under both its names. */
const changedFiles = (
  effects: Effects,
  root: string,
  {base, head}: Commits
): string[] => {
  const args = ['--no-ext-diff', '--no-renames', '--name-only', base, head];

  return splitZStream(git(effects, root, gitZArgs('diff', args)));
};

export const selectForCheck = (
  effects: Effects,
  mainRoot: string,
  {commits, trees}: {commits: Commits; trees: Trees}
): {plan: StartPlan; selection: Selection} => {
  const span = {from: commits.base, root: mainRoot, to: commits.head};
  const changed = changedFiles(effects, mainRoot, commits);
  const written = changedRanges(effects, span);
  const extract = chunksOf(trees.head, {ranges: written});
  const {doubted, records} = selectRecords(effects, mainRoot, {
    changed,
    commits,
    extract,
    trees,
  });

  return {
    plan: {
      extract,
      kept: [],
      recheck: doubted.map((row, index) => claimAgain(row, index)),
      sampled: [],
      wording: [],
    },
    selection: {
      goneNames: findGoneNames(trees, {
        changed,
        renames: renamesSince(effects, span),
        written,
      }),
      records,
    },
  };
};
