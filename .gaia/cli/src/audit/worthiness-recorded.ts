/**
 * The test-value rows: the tests a worthiness pass left unfixed, each kept in
 * the summary comment until its test is proven deleted, rewritten or judged
 * again.
 *
 * Two places hold them between runs: the run folder's
 * `recorded-residuals.jsonl`, which the worthiness step writes, and the newest
 * record. Either can lack a row the other has, so a run starts from the
 * record's rows (`seedTestRows`) and, when it publishes, drops from both the
 * rows whose test it judged worth keeping, puts back into the file any other it
 * lacks, has the step prune the file against the tree, and lists what is left
 * (`refreshTestRows`).
 */
import path from 'node:path';
import {OUT_OF_SCOPE_FALLBACK_FINDING_CLASS} from '../schemas/finding-class.js';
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

/**
 * Prunes the recorded file against the tree; false when the step could not, or
 * when the tree holds an edit no commit does, which proves nothing of the head.
 */
export const pruneRecordedTests = (context: PruneContext): boolean => {
  const {auditFolder, effects, root, runFolder} = context;
  const diff = effects.run('git', ['-C', root, 'diff', '--quiet', 'HEAD']);

  if (diff.exitCode !== 0) {
    appendEvent(effects, auditFolder, {kind: 'worthiness-prune-skipped'});

    return false;
  }

  const {exitCode} = runWorthinessStep(context, 'prune', [
    '--root',
    root,
    '--run-folder',
    runFolder,
  ]);

  if (exitCode !== 0) {
    appendEvent(effects, auditFolder, {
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

const parseRows = (recorded: readonly string[]): RecordedRow[] =>
  recorded.flatMap((line) => parseRow(line) ?? []);

// A row as the step's own settle writes it, so the step reads it back as one.
const recordedLine = ({line, path: file, summary, test}: TestRow): string =>
  JSON.stringify({
    file,
    finding_class: OUT_OF_SCOPE_FALLBACK_FINDING_CLASS,
    fullName: test.fullName,
    line,
    member: 'worthiness-evaluator',
    path: file,
    reason: summary.slice(`${test.fullName}: `.length),
    signal: test.signal,
    source: 'worthiness',
  });

const asText = (recorded: readonly string[]): string =>
  recorded.map((line) => `${line}\n`).join('');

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

// An older record's row names no test, so only its summary says which it is.
const isAbout = (
  entry: Leftover,
  {fullName, path: file}: Pick<RecordedRow, 'fullName' | 'path'>
): boolean => entry.path === file && entry.summary.startsWith(`${fullName}: `);

const recordedFile = (runFolder: string): string =>
  path.join(runFolder, 'recorded-residuals.jsonl');

/**
 * Starts a run from the test-value rows this pull request's newest record
 * lists. One that names no test takes its recorded row's, before a prune can
 * drop that row.
 */
export const seedTestRows = (
  context: Pick<
    FlowContext,
    'effects' | 'mainRoot' | 'pr' | 'runFolder' | 'state'
  >
): void => {
  const unclaimed = parseRows(
    lines(context.effects.readFile(recordedFile(context.runFolder)) ?? '')
  );

  context.state.earlierLeftovers = (newestRecord(context)?.leftovers ?? [])
    .filter(isWorthinessRow)
    .map((entry) => {
      const index =
        entry.test === undefined ?
          unclaimed.findIndex((row) => isAbout(entry, row))
        : -1;

      if (index === -1) return entry;

      const [{fullName, signal}] = unclaimed.splice(index, 1) as [RecordedRow];

      return {...entry, test: {fullName, signal}};
    });
};

/**
 * Carries the leftovers of the record a run continues from. The test-value
 * rows the run started with are the same rows or newer ones, so they stand;
 * when it started with none, the record's own are carried.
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

// An unnamed row's test, when every test of its name was judged worth keeping.
const isUnnamedKept = (
  {judgedTests = []}: AuditState,
  entry: Leftover
): boolean => {
  const named = judgedTests.filter(({file, fullName}) =>
    isAbout(entry, {fullName, path: file})
  );

  return named.length > 0 && named.every(({route}) => route === 'keep');
};

const asLeftover = (row: RecordedRow, held: readonly Leftover[]): Leftover => {
  const key = rowKey(row);
  const named =
    held.find((entry) => isTestRow(entry) && keyOf(entry) === key) ??
    held.find((entry) => entry.test === undefined && isAbout(entry, row));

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
 * goes only on proof that its test is gone, rewritten or judged again; a prune
 * that fails proves nothing.
 */
export const refreshTestRows = (
  context: Pick<FlowContext, 'state'> & PruneContext
): void => {
  const {effects, runFolder, state} = context;
  const file = recordedFile(runFolder);
  const text = effects.readFile(file);
  const before = lines(text ?? '');
  const earlier = state.earlierLeftovers ?? [];
  const held = [...state.leftovers, ...earlier].filter(isWorthinessRow);

  if (before.length === 0 && held.length === 0) return;

  const keptKeys = new Set(
    (state.judgedTests ?? [])
      .filter(({route}) => route === 'keep')
      .map((judged) => testKey(judged.file, judged.fullName, judged.signal))
  );
  const standing = before.filter((line) => {
    const row = parseRow(line);

    return row === undefined || !keptKeys.has(rowKey(row));
  });
  const own = state.leftovers.filter(isTestRow);
  const supersededKeys = new Set([...keptKeys, ...own.map(keyOf)]);
  const missing = missingFrom(parseRows(standing), [
    ...own,
    ...earlier
      .filter(isTestRow)
      .filter((entry) => !supersededKeys.has(keyOf(entry))),
  ]);

  const added = asText(missing.map(recordedLine));

  if (standing.length < before.length) {
    effects.writeFile(file, `${asText(standing)}${added}`);
  } else if (added !== '') {
    // Appended, since a file that could not be read may still hold rows. A
    // write cut short can leave the last line without its newline.
    const lineEnd = !!text && !text.endsWith('\n') ? '\n' : '';

    effects.mkdir(runFolder);
    effects.appendFile(file, `${lineEnd}${added}`);
  }

  const isPruned = pruneRecordedTests(context);
  const after = effects.readFile(file);

  // The file exists by now, so it could not be read.
  if (after === undefined && (text !== undefined || added !== '')) return;

  const rows = parseRows(lines(after ?? '')).filter(
    (row) => isPruned || !isJudgedAgain(state, row)
  );
  const isKeptAside = (entry: Leftover): boolean =>
    !isWorthinessRow(entry) ||
    (entry.test === undefined &&
      !rows.some((row) => isAbout(entry, row)) &&
      !isUnnamedKept(state, entry));

  state.leftovers = [
    ...state.leftovers.filter(isKeptAside),
    ...rows.map((row) => asLeftover(row, held)),
  ];
  state.earlierLeftovers = earlier.filter(isKeptAside);
};
