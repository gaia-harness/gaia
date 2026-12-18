/**
 * The test-value rows: the tests a worthiness pass left unfixed, each kept in
 * the summary comment until the code shows its test deleted, rewritten or
 * judged again.
 *
 * Two places hold them between runs: the run folder's
 * `recorded-residuals.jsonl`, which the worthiness step writes, and the newest
 * record. Either can lack a row the other has, so a run starts from the
 * record's rows (`seedTestRows`) and, when it publishes, puts back into the
 * file any it lacks, has the step prune the file against the tree, and lists
 * what is left (`refreshTestRows`).
 */
import path from 'node:path';
import type {ProcessResult} from '../util/run-process.js';
import type {AuditState, FlowContext, Leftover} from './state.js';
import {appendEvent} from './state.js';
import {isRecord, lines, parseJson} from './step-helpers.js';
import {newestRecord} from './tier.js';

/** The leftover class every test-value row carries, before its route. */
const WORTHINESS_CLASS_PREFIX = 'worthiness/';

// The class a recorded row takes when no run named its route: the file keeps
// the reason, not the verdict that led to it.
const RECORDED_CLASS = `${WORTHINESS_CLASS_PREFIX}residual`;

type PruneContext = Pick<FlowContext, 'auditFolder' | 'root' | 'runFolder'> &
  StepContext;

type RecordedRow = {
  fullName: string;
  line: number;
  path: string;
  reason: string;
  signal: string;
};

type StepContext = Pick<FlowContext, 'effects' | 'machineryRoot'>;

/** A row that names its test; one an older record holds names none. */
type TestRow = Leftover & Required<Pick<Leftover, 'test'>>;

/** Runs one verb of the worthiness step's script. */
export const runWorthinessStep = (
  {effects, machineryRoot}: StepContext,
  verb: string,
  args: readonly string[]
): ProcessResult =>
  effects.run('bash', [
    path.join(machineryRoot, '.gaia/scripts/worthiness-step.sh'),
    verb,
    ...args,
  ]);

/** Prunes the recorded file against the tree; false when the step could not. */
export const pruneRecordedTests = (context: PruneContext): boolean => {
  const {exitCode} = runWorthinessStep(context, 'prune', [
    '--root',
    context.root,
    '--run-folder',
    context.runFolder,
  ]);

  if (exitCode !== 0) {
    appendEvent(context.effects, context.auditFolder, {
      exitCode,
      kind: 'worthiness-prune-failed',
    });
  }

  return exitCode === 0;
};

const isWorthinessRow = (entry: Leftover): boolean =>
  entry.class.startsWith(WORTHINESS_CLASS_PREFIX);

const isTestRow = (entry: Leftover): entry is TestRow =>
  isWorthinessRow(entry) && entry.test !== undefined;

const isUnnamedRow = (entry: Leftover): boolean =>
  isWorthinessRow(entry) && entry.test === undefined;

const testKey = (file: string, fullName: string, signal: string): string =>
  JSON.stringify([file, fullName, signal]);

const keyOf = (entry: TestRow): string =>
  testKey(entry.path, entry.test.fullName, entry.test.signal);

const rowKey = (row: RecordedRow): string =>
  testKey(row.path, row.fullName, row.signal);

const parseRow = (line: string): RecordedRow | undefined => {
  const row = parseJson(line);

  return (
      isRecord(row) &&
        row.source === 'worthiness' &&
        typeof row.path === 'string' &&
        row.path !== '' &&
        Number.isInteger(row.line) &&
        (row.line as number) > 0 &&
        typeof row.fullName === 'string' &&
        typeof row.reason === 'string' &&
        typeof row.signal === 'string'
    ) ?
      {
        fullName: row.fullName,
        line: row.line as number,
        path: row.path,
        reason: row.reason,
        signal: row.signal,
      }
    : undefined;
};

const parseRows = (text: string): RecordedRow[] =>
  lines(text).flatMap((line) => parseRow(line) ?? []);

// A row as the step's own settle writes it, so the step reads it back as one.
const recordedLine = ({line, path: file, summary, test}: TestRow): string =>
  JSON.stringify({
    file,
    finding_class: 'holistic/unclassified',
    fullName: test.fullName,
    line,
    member: 'worthiness-evaluator',
    path: file,
    reason: summary.slice(`${test.fullName}: `.length),
    signal: test.signal,
    source: 'worthiness',
  });

// The rows of `held` the file lacks. Tests that share a name and signal are
// counted, since nothing but a line, which moves, tells them apart.
const missingFrom = (
  recorded: readonly RecordedRow[],
  held: readonly TestRow[]
): TestRow[] => {
  const unmatched = recorded.map(rowKey);

  return held.filter((entry) => {
    const index = unmatched.indexOf(keyOf(entry));

    if (index === -1) return true;

    unmatched.splice(index, 1);

    return false;
  });
};

/** Starts a run from the test-value rows this pull request's newest record lists. */
export const seedTestRows = (
  context: Pick<FlowContext, 'effects' | 'mainRoot' | 'pr' | 'state'>
): void => {
  const rows = (newestRecord(context)?.leftovers ?? []).filter(isWorthinessRow);

  if (rows.length > 0) context.state.earlierLeftovers = rows;
};

/**
 * Carries the leftovers of the record a run continues from. The test-value
 * rows the run started with are the same rows or newer ones, so they stand.
 */
export const carryLeftovers = (
  state: AuditState,
  leftovers: readonly Leftover[]
): void => {
  const seeded = state.earlierLeftovers ?? [];

  state.earlierLeftovers = [
    ...seeded,
    ...leftovers.filter(
      (entry) => seeded.length === 0 || !isWorthinessRow(entry)
    ),
  ];
};

// Judged by this run at another signal, and no longer at the row's own: proof
// its test was rewritten, when the prune could not give it.
const isJudgedAgain = (
  {judgedTests = []}: AuditState,
  row: RecordedRow
): boolean => {
  const named = judgedTests.filter(
    ({file, fullName}) => file === row.path && fullName === row.fullName
  );

  return named.length > 0 && named.every(({signal}) => signal !== row.signal);
};

// An older record's row names no test, so only its summary says which it is.
const isAbout = (entry: Leftover, row: RecordedRow): boolean =>
  entry.path === row.path && entry.summary.startsWith(`${row.fullName}: `);

const asLeftover = (row: RecordedRow, held: readonly Leftover[]): Leftover => {
  const key = rowKey(row);
  const named =
    held.find((entry) => isTestRow(entry) && keyOf(entry) === key) ??
    held.find((entry) => isUnnamedRow(entry) && isAbout(entry, row));

  return {
    class: named?.class ?? RECORDED_CLASS,
    line: row.line,
    path: row.path,
    summary: `${row.fullName}: ${row.reason}`,
    test: {fullName: row.fullName, signal: row.signal},
  };
};

/**
 * Brings the run's test-value rows up to the tree as it stands: called once,
 * as the run publishes, so a park and a late fix commit are covered too. A row
 * goes only on proof that its test is gone, rewritten or judged again; a file
 * or a prune that fails proves nothing.
 */
export const refreshTestRows = (
  context: Pick<FlowContext, 'state'> & PruneContext
): void => {
  const {effects, runFolder, state} = context;
  const file = path.join(runFolder, 'recorded-residuals.jsonl');
  const before = effects.readFile(file);
  const earlier = state.earlierLeftovers ?? [];
  const held = [...state.leftovers, ...earlier].filter(isWorthinessRow);

  if (before === undefined && held.length === 0) return;

  const recorded = parseRows(before ?? '');
  const own = state.leftovers.filter(isTestRow);
  const ownKeys = new Set(own.map(keyOf));
  const missing = [
    ...missingFrom(recorded, own),
    ...missingFrom(recorded, earlier.filter(isTestRow)).filter(
      (entry) => !ownKeys.has(keyOf(entry))
    ),
  ];

  if (missing.length > 0) {
    const isLineOpen = (before ?? '') !== '' && !before?.endsWith('\n');

    effects.mkdir(runFolder);
    effects.appendFile(
      file,
      // A write cut short can leave the last line without its newline.
      `${isLineOpen ? '\n' : ''}${missing.map(recordedLine).join('\n')}\n`
    );
  }

  const isPruned = pruneRecordedTests(context);
  const after = effects.readFile(file);

  if (after === undefined) return;

  const rows = parseRows(after).filter(
    (row) => isPruned || !isJudgedAgain(state, row)
  );
  const isKeptAside = (entry: Leftover): boolean =>
    !isWorthinessRow(entry) ||
    (isUnnamedRow(entry) && !rows.some((row) => isAbout(entry, row)));

  state.leftovers = [
    ...state.leftovers.filter(isKeptAside),
    ...rows.map((row) => asLeftover(row, held)),
  ];

  if (state.earlierLeftovers !== undefined) {
    state.earlierLeftovers = earlier.filter(isKeptAside);
  }
};
