/** Opens a run: pins a commit and works out what has to be read and judged. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {BATCH_WORDS, chunkFiles, messageLines} from './batches.js';
import {findingStop, settlingStop} from './budget.js';
import {groupBy} from './group-by.js';
import {ledgerFolder, readClaimLedger, readLedgerHead} from './ledger-store.js';
import type {LedgerHead} from './ledger-store.js';
import {
  changedRanges,
  relocateRows,
  renamesSince,
  selectRecheck,
} from './ledger.js';
import type {LedgerRow, Range} from './ledger.js';
import {judgedTree, writeRun, writeStart} from './run-record.js';
import type {RunRecord, StartPlan} from './run-record.js';
import {readJson, writeJson} from './run-store.js';
import {isProse, stratumOf} from './scope.js';
import {openTree} from './tree.js';
import type {Tree} from './tree.js';
import type {Chunk, Claim} from './types.js';
import {addWorktree, currentMain, git} from './worktrees.js';

export type StartOptions = {
  capUsd: number;
  isFull: boolean;
  seed: number;
};

/** Claims the trigger would skip that are judged anyway, to measure what it misses. */
const SAMPLED_SKIPS = 100;

/** The id a claim judged again has, by its place in the list. */
export const recheckId = (index: number): string =>
  `T000-${String(index + 1).padStart(3, '0')}`;

const openRunFile = (mainRoot: string): string =>
  path.join(ledgerFolder(mainRoot), 'open.json');

/** The folder of the run that has started and not finished. */
export const openRun = (
  effects: Effects,
  mainRoot: string
): string | undefined => {
  const open = readJson(effects, openRunFile(mainRoot)) as
    undefined | {id: null | string};

  return open?.id ?
      path.join(ledgerFolder(mainRoot), 'runs', open.id)
    : undefined;
};

export const setOpenRun = (
  effects: Effects,
  mainRoot: string,
  id: null | string
): void => {
  writeJson(effects, openRunFile(mainRoot), {id});
};

type Reading = {files?: ReadonlySet<string>; ranges: readonly Range[]};

/** The files the sweep reads, whole where `reading` names them and by range otherwise. */
export const chunksOf = (tree: Tree, reading?: Reading): Chunk[] =>
  chunkFiles(
    tree.files().flatMap((file) => {
      const stratum = stratumOf(file);
      const ranges = reading?.ranges.filter((range) => range.path === file);
      const isWhole = reading === undefined || reading.files?.has(file);

      if (stratum === undefined || (!isWhole && ranges?.length === 0)) {
        return [];
      }

      return [
        {
          path: file,
          stratum,
          text: (tree.lines(file) ?? []).join('\n'),
          ...(!isWhole && {ranges}),
        },
      ];
    }),
    BATCH_WORDS
  );

// A Markdown file in a code folder is instructions too, not comments or code.
const isProseChunk = ({path: file, stratum}: Chunk): boolean =>
  file.endsWith('.md') || isProse(stratum);

const fullPlan = (tree: Tree): StartPlan => {
  const chunks = chunksOf(tree);

  return {
    extract: chunks,
    kept: [],
    recheck: [],
    sampled: [],
    wording: chunks.filter(isProseChunk),
  };
};

const holds = (chunks: readonly Chunk[]): ((row: LedgerRow) => boolean) => {
  const byPath = groupBy(chunks, (chunk) => chunk.path);

  return ({line, path: file}) =>
    byPath.get(file)?.some(({end, start}) => line >= start && line <= end) ??
    false;
};

/** The ledger rows that do not stand under a released changelog heading by now. */
const stillStated = (
  effects: Effects,
  {
    from,
    rows,
    sha,
    tree,
  }: {from: string; rows: readonly LedgerRow[]; sha: string; tree: Tree}
): LedgerRow[] => {
  const isUnreleased = holds(
    chunksOf(tree, {files: new Set(['CHANGELOG.md']), ranges: []})
  );
  const located = relocateRows({effects, from, rows, sha, tree});

  return rows.filter((_row, index) => {
    const {isFound, row} = located[index]!;

    return row.path !== 'CHANGELOG.md' || !isFound || isUnreleased(row);
  });
};

/** A ledger row as a claim to judge, by its place in the list. */
export const claimAgain = (row: LedgerRow, index: number): Claim => ({
  claim: row.claim,
  id: recheckId(index),
  kind: row.kind,
  line: row.line,
  path: row.path,
  quote: row.quote,
  stratum: row.stratum,
  surface: row.surface,
});

/**
 * The rows that stand at `sha`, and those to judge again. Text read again
 * gives its claims again, so its old rows are in neither; `nextRows` decides
 * which of them stay. A row whose line changed is always such text, or the
 * statement is gone.
 */
export const splitRows = ({
  extract,
  rows,
  ...at
}: Parameters<typeof selectRecheck>[0] & {
  /** The text that is read again. */
  extract: readonly Chunk[];
}): ReturnType<typeof selectRecheck> => {
  const {kept, recheck} = selectRecheck({
    ...at,
    rows: stillStated(at.effects, {...at, rows}),
  });
  const isReadAgain = holds(extract);

  return {
    kept: kept.filter((row) => !isReadAgain(row)),
    recheck: recheck.filter(
      ({row, why}) => why !== 'line' && !isReadAgain(row)
    ),
  };
};

/** What changed since the ledger: new text to extract, and old claims to judge again. */
const changesPlan = (
  effects: Effects,
  {
    commit,
    head,
    rows,
    seed,
    tree,
  }: {
    commit: string;
    head: LedgerHead;
    rows: readonly LedgerRow[];
    seed: number;
    tree: Tree;
  }
): StartPlan => {
  const span = {from: head.commit, root: tree.root, to: commit};
  const ranges = changedRanges(effects, span);
  const renames = renamesSince(effects, span);
  const renamed = (files: readonly string[]): Set<string> =>
    new Set(files.map((file) => renames.get(file) ?? file));
  const extract = chunksOf(tree, {files: renamed(head.notExtracted), ranges});
  const {kept: standing, recheck: again} = splitRows({
    effects,
    extract,
    from: head.commit,
    rows,
    sampleSize: SAMPLED_SKIPS,
    seed,
    sha: commit,
    tree,
  });
  const notReworded = renamed(head.notReadForWording);
  const judgedAgain = again.map(({row, why}, index) => ({
    claim: claimAgain(row, index),
    why,
  }));

  return {
    extract,
    kept: standing,
    recheck: judgedAgain.map(({claim}) => claim),
    sampled: judgedAgain
      .filter(({why}) => why === 'sample')
      .map(({claim}) => claim.id),
    wording: [
      ...chunksOf(tree, {files: notReworded, ranges}).filter(isProseChunk),
      // The ledger knows which lines of a code file print something.
      ...messageLines(
        [...standing, ...again.map(({row}) => row)].filter(({path: file}) =>
          notReworded.has(file)
        ),
        tree
      ),
    ],
  };
};

const runsFolder = (mainRoot: string): string =>
  path.join(ledgerFolder(mainRoot), 'runs');

// No call ever ran in a run that was never recorded, so its tree holds no work.
const removeUnrecorded = (
  effects: Effects,
  mainRoot: string,
  folder: string
): void => {
  git(effects, mainRoot, ['worktree', 'remove', '--force', judgedTree(folder)]);
  effects.run('rm', ['-rf', folder]);
};

/** Removes what a start that was killed while planning left behind. */
const clearUnrecorded = (effects: Effects, mainRoot: string): void => {
  const listed = git(effects, mainRoot, ['worktree', 'list', '--porcelain']);
  const runTree = /\/truth-ledger\/runs\/([^/]+)\/[^/]+$/;

  const folders = listed.split('\n').flatMap((line) => {
    const id =
      line.startsWith('worktree ') ? runTree.exec(line)?.[1] : undefined;

    if (id === undefined) return [];

    const folder = path.join(runsFolder(mainRoot), id);

    return line.endsWith(`/${path.basename(judgedTree(folder))}`) ?
        [folder]
      : [];
  });

  for (const folder of folders) {
    if (effects.readFile(path.join(folder, 'run.json')) === undefined) {
      removeUnrecorded(effects, mainRoot, folder);
    }
  }
};

/** Creates the run folder, its worktree and its plan, and returns the folder. */
export const startRun = (
  effects: Effects,
  mainRoot: string,
  {capUsd, isFull, seed}: StartOptions
): string => {
  const open = openRun(effects, mainRoot);

  if (open !== undefined) {
    throw new Error(`a run is already open: ${open}`);
  }

  clearUnrecorded(effects, mainRoot);

  const commit = currentMain(effects, mainRoot);
  const head = isFull ? undefined : readLedgerHead(effects, mainRoot);
  const id = effects.now().toISOString().slice(0, 23).replaceAll(':', '');
  const runFolder = path.join(ledgerFolder(mainRoot), 'runs', id);
  const record: RunRecord = {
    capUsd,
    commit,
    findingUsd: findingStop(capUsd),
    id,
    isJudgingExtracted: true,
    isLookingTwice: true,
    mode: head === undefined ? 'full' : 'changes',
    seed,
    settlingUsd: settlingStop(capUsd),
  };

  effects.mkdir(runFolder);
  addWorktree(effects, {commit, folder: judgedTree(runFolder), mainRoot});

  try {
    const tree = openTree(effects, judgedTree(runFolder));

    writeStart(
      effects,
      runFolder,
      head === undefined ?
        fullPlan(tree)
      : changesPlan(effects, {
          commit,
          head,
          rows: readClaimLedger(effects, mainRoot),
          seed,
          tree,
        })
    );
    writeRun(effects, runFolder, record);
  } catch (error: unknown) {
    removeUnrecorded(effects, mainRoot, runFolder);

    throw error;
  }

  setOpenRun(effects, mainRoot, id);

  return runFolder;
};
