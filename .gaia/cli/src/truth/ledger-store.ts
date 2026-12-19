/** The ledger's files, and what a finished run writes to them. */
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {lines} from '../audit/step-helpers.js';
import {resolveEvidence} from './evidence.js';
import {wordingChunks} from './finding-batches.js';
import {readFixes} from './fix-store.js';
import type {FixRecord} from './fix-store.js';
import {toLedgerRow} from './ledger.js';
import type {LedgerRow} from './ledger.js';
import {confirmTree, judgedTree, readRun, readStart} from './run-record.js';
import type {RunRecord} from './run-record.js';
import {readJson, readSpend, writeJson} from './run-store.js';
import {foundWordings, settledWordings, settleRun} from './settle.js';
import type {SettledWording} from './settle.js';
import {answeredBatches, readPlan, STAGES} from './stage-plan.js';
import {openTree} from './tree.js';
import type {Tree} from './tree.js';
import type {Chunk, FoundWording, WordingCheck} from './types.js';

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

export const readWordingLedger = (
  effects: Effects,
  mainRoot: string
): WordingRow[] => readLines(effects, fileIn(mainRoot, 'wordings.jsonl'));

/** Each claim's share of every batch it was in. */
const costByClaim = (
  effects: Effects,
  runFolder: string
): Map<string, number> => {
  const {usdByBatch} = readSpend(effects, runFolder);
  const costs = new Map<string, number>();

  for (const {id, rows} of STAGES.flatMap((stage) =>
    readPlan<{id?: string}>(effects, runFolder, stage)
  )) {
    for (const row of rows) {
      // A range to read has no id: only judging is counted.
      if (row.id !== undefined) {
        costs.set(
          row.id,
          (costs.get(row.id) ?? 0) + (usdByBatch[id] ?? 0) / rows.length
        );
      }
    }
  }

  return costs;
};

/** The files that hold a range no accepted answer covers. */
export const unreadFiles = (
  {effects, runFolder}: {effects: Effects; runFolder: string},
  tree: Tree,
  stage: 'extract' | 'wording'
): string[] => {
  const chunks =
    stage === 'extract' ?
      readStart(effects, runFolder).extract
    : wordingChunks({effects, runFolder}, tree);
  const answered = new Set(
    answeredBatches<Chunk>(effects, runFolder, stage).flatMap(({rows}) =>
      rows.map((row) => `${row.path}:${row.start}`)
    )
  );

  return [
    ...new Set(
      chunks
        .filter((chunk) => !answered.has(`${chunk.path}:${chunk.start}`))
        .map((chunk) => chunk.path)
    ),
  ];
};

const claimRows = (
  effects: Effects,
  runFolder: string,
  {
    fixes,
    record,
  }: {fixes: Readonly<Record<string, FixRecord>>; record: RunRecord}
): LedgerRow[] => {
  const tree = openTree(effects, judgedTree(runFolder));
  const current = openTree(effects, confirmTree(runFolder, record));
  const costs = costByClaim(effects, runFolder);

  return settleRun(effects, runFolder, tree).claims.flatMap(
    ({claim, confirmation, evidence, judges, verdict}) => {
      if (verdict === 'gone') return [];

      const resolved = resolveEvidence(
        judges.includes('confirm') ? current : tree,
        evidence
      );
      const isFixed = fixes[claim.id]?.isDone === true;

      return [
        toLedgerRow(tree, {
          claim,
          costUsd: Number((costs.get(claim.id) ?? 0).toFixed(4)),
          evidence:
            resolved.isOk ? resolved.evidence : {citations: [], searches: []},
          judges,
          sha: record.commit,
          verdict,
          ...(isFixed && confirmation?.action && {fix: confirmation.action}),
        }),
      ];
    }
  );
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
  const {kept} = readStart(effects, runFolder);
  const settled = settledWordings(effects, runFolder);
  const tree = openTree(effects, judgedTree(runFolder));
  const fixes = readFixes(effects, runFolder);
  const wordings = new Map(
    [
      ...readWordingLedger(effects, mainRoot),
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
      ]),
    ],
    run: record.id,
  };

  effects.mkdir(ledgerFolder(mainRoot));
  writeLines(effects, fileIn(mainRoot, 'claims.jsonl'), [
    ...kept,
    ...claimRows(effects, runFolder, {fixes, record}),
  ]);
  writeLines(effects, fileIn(mainRoot, 'wordings.jsonl'), [
    ...wordings.values(),
  ]);
  writeJson(effects, fileIn(mainRoot, 'ledger.json'), head);

  return head;
};
