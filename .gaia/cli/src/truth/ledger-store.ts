/** The ledger's files, and what a finished run writes to them. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {lines} from '../audit/step-helpers.js';
import {rowKey} from './batches.js';
import {readFixes} from './fix-store.js';
import type {FixRecord} from './fix-store.js';
import {nextRows, settledRows} from './ledger-rows.js';
import {relocateRows, renamesSince} from './ledger.js';
import type {LedgerRow, LocatedRow} from './ledger.js';
import {confirmTree, judgedTree, readRun, readStart} from './run-record.js';
import type {RunRecord} from './run-record.js';
import {readJson, writeJson} from './run-store.js';
import {foundWordings, settledWordings, wordingChunks} from './settle.js';
import type {SettledWording} from './settle.js';
import {answeredRows} from './stage-plan.js';
import {openTree} from './tree.js';
import type {Tree} from './tree.js';
import type {Chunk, FoundWording, WordingCheck} from './types.js';
import {addWorktree} from './worktrees.js';

/** Where the last finished run left off. */
export type LedgerHead = {
  commit: string;
  /** Files to take whole next time: some range of them was never extracted. */
  notExtracted: string[];
  notReadForWording: string[];
  run: string;
};

type WordingRow = Pick<FoundWording, 'kind' | 'new' | 'old' | 'path'> & {
  isApplied: boolean;
  sha: string;
  verdict: WordingCheck['verdict'];
};

export const ledgerFolder = (mainRoot: string): string =>
  path.join(mainRoot, '.notebook/research/truth-ledger');

const fileIn = (mainRoot: string, name: string): string =>
  path.join(ledgerFolder(mainRoot), name);

const readLines = <Row>(effects: Effects, file: string): Row[] =>
  lines(effects.readFile(file) ?? '').map((line) => JSON.parse(line) as Row);

const writeLines = (
  effects: Effects,
  file: string,
  rows: readonly unknown[]
): void => {
  effects.writeFile(
    file,
    rows.map((row) => `${JSON.stringify(row)}\n`).join('')
  );
};

/** Nothing before the first run finishes. */
export const readLedgerHead = (
  effects: Effects,
  mainRoot: string
): LedgerHead | undefined =>
  readJson(effects, fileIn(mainRoot, 'ledger.json')) as LedgerHead | undefined;

export const readClaimLedger = (
  effects: Effects,
  mainRoot: string
): LedgerRow[] => readLines(effects, fileIn(mainRoot, 'claims.jsonl'));

/** The rewording rows, each at the path its file has at `sha`. */
export const readWordingLedger = (
  effects: Effects,
  mainRoot: string,
  {root, sha}: {root: string; sha: string}
): WordingRow[] => {
  const head = readLedgerHead(effects, mainRoot);
  const rows = readLines<WordingRow>(
    effects,
    fileIn(mainRoot, 'wordings.jsonl')
  );

  if (head === undefined) return rows;

  const renames = renamesSince(effects, {from: head.commit, root, to: sha});

  return rows.map((row) => ({
    ...row,
    path: renames.get(row.path) ?? row.path,
  }));
};

/** The ranges no accepted answer covers. */
export const unreadChunks = (
  {effects, runFolder}: {effects: Effects; runFolder: string},
  tree: Tree,
  stage: 'extract' | 'wording'
): Chunk[] => {
  const chunks =
    stage === 'extract' ?
      readStart(effects, runFolder).extract
    : wordingChunks(effects, runFolder, tree);
  const answered = new Set(
    answeredRows<Chunk>(effects, runFolder, stage).map((row) => rowKey(row))
  );

  return chunks.filter((chunk) => !answered.has(rowKey(chunk)));
};

/** The files that hold a range no accepted answer covers. */
export const unreadFiles = (
  ...asked: Parameters<typeof unreadChunks>
): string[] => [...new Set(unreadChunks(...asked).map(({path: file}) => file))];

/** The last run's rows as they stand at this run's commit. */
const oldRows = (
  effects: Effects,
  mainRoot: string,
  {sha, tree}: {sha: string; tree: Tree}
): LocatedRow[] => {
  const head = readLedgerHead(effects, mainRoot);

  return head === undefined ?
      []
    : relocateRows({
        effects,
        from: head.commit,
        rows: readClaimLedger(effects, mainRoot),
        sha,
        tree,
      });
};

const wordingRows = (
  settled: readonly SettledWording[],
  fixes: Readonly<Record<string, FixRecord>>,
  {commit}: RunRecord
): WordingRow[] =>
  settled.map(({check, id, kind, new: next, old, path: file}) => ({
    isApplied: fixes[id]?.isDone === true,
    kind,
    new: next,
    old,
    path: file,
    sha: commit,
    verdict: check.verdict,
  }));

/** Writes what the run judged. The head goes last, so a cut-off write is done again. */
export const writeLedger = (
  effects: Effects,
  mainRoot: string,
  runFolder: string
): LedgerHead => {
  const record = readRun(effects, runFolder);
  const settled = settledWordings(effects, runFolder);

  // Evidence read from a tree that is gone would be empty, so it is put back.
  addWorktree(effects, {
    commit: record.commit,
    folder: judgedTree(runFolder),
    mainRoot,
  });
  addWorktree(effects, {
    commit: record.confirmCommit ?? record.commit,
    folder: confirmTree(runFolder, record),
    mainRoot,
  });

  const tree = openTree(effects, judgedTree(runFolder));
  const fixes = readFixes(effects, runFolder);
  const wordings = new Map(
    [
      ...readWordingLedger(effects, mainRoot, {
        root: tree.root,
        sha: record.commit,
      }),
      ...wordingRows(settled, fixes, record),
    ].map((row) => [`${row.path}\n${row.old}`, row])
  );
  const isSettled = new Set(settled.map(({id}) => id));
  const head: LedgerHead = {
    commit: record.commit,
    notExtracted: unreadFiles({effects, runFolder}, tree, 'extract'),
    notReadForWording: [
      ...new Set([
        ...unreadFiles({effects, runFolder}, tree, 'wording'),
        ...foundWordings(effects, runFolder)
          .filter(
            ({id, old, path: file}) =>
              !isSettled.has(id) && !wordings.has(`${file}\n${old}`)
          )
          .map(({path: file}) => file),
        // An approved rewording nobody applied is proposed again.
        ...settled
          .filter(
            ({check, id}) =>
              check.verdict !== 'reject' && fixes[id]?.isDone !== true
          )
          .map(({path: file}) => file),
      ]),
    ],
    run: record.id,
  };

  effects.mkdir(ledgerFolder(mainRoot));
  writeLines(
    effects,
    fileIn(mainRoot, 'claims.jsonl'),
    nextRows(tree, {
      old: oldRows(effects, mainRoot, {sha: record.commit, tree}),
      settled: settledRows(effects, runFolder, {fixes, record, tree}),
    })
  );
  writeLines(effects, fileIn(mainRoot, 'wordings.jsonl'), [
    ...wordings.values(),
  ]);
  writeJson(effects, fileIn(mainRoot, 'ledger.json'), head);

  return head;
};
