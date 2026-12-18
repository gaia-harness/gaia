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
 *
 * The run folder is named for the branch, so a recorded row carries its pull
 * request's number: from the step when it was given one, else stamped here.
 */
import {z} from 'zod';
import {OUT_OF_SCOPE_FALLBACK_FINDING_CLASS} from '../schemas/finding-class.js';
import type {AuditState, FlowContext, Leftover} from './state.js';
import {lines, parseJson} from './step-helpers.js';
import {newestRecord} from './tier.js';
import {pruneRecordedTests, recordedFile} from './worthiness.js';
import type {PruneContext} from './worthiness.js';

/** The leftover class every test-value row carries, before its route. */
const WORTHINESS_CLASS_PREFIX = 'worthiness/';

// The class a recorded row takes when no run named its route: the file keeps
// the reason, not the verdict that led to it.
const RECORDED_CLASS = `${WORTHINESS_CLASS_PREFIX}residual`;

const recordedRowSchema = z.object({
  fullName: z.string(),
  line: z.int().positive(),
  path: z.string().min(1),
  /** The pull request that recorded it; absent until one claims it. */
  pr: z.number().optional(),
  reason: z.string(),
  signal: z.string(),
  source: z.literal('worthiness'),
});

type RecordedRow = Omit<z.infer<typeof recordedRowSchema>, 'source'>;

/** A row that names its test; one an older record holds names none. */
type TestRow = Leftover & Required<Pick<Leftover, 'test'>>;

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

const parseRow = (line: string): RecordedRow | undefined =>
  recordedRowSchema.safeParse(parseJson(line)).data;

const parseRows = (recorded: readonly string[]): RecordedRow[] =>
  recorded.flatMap((line) => parseRow(line) ?? []);

const isOfPullRequest = (row: RecordedRow, pr: number): boolean =>
  row.pr === undefined || row.pr === pr;

const ownRows = (recorded: readonly string[], pr: number): RecordedRow[] =>
  parseRows(recorded).filter((row) => isOfPullRequest(row, pr));

// A row as the step's own settle writes it, so the step reads it back as one.
const recordedLine = (
  {line, path: file, summary, test}: TestRow,
  pr: number
): string =>
  JSON.stringify({
    file,
    finding_class: OUT_OF_SCOPE_FALLBACK_FINDING_CLASS,
    fullName: test.fullName,
    line,
    member: 'worthiness-evaluator',
    path: file,
    pr,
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

// An older record's row names no test, so only its summary says which it is. A
// name can open another (`parse` and `parse: empty`), so a summary that splits
// more than one way is this test's only when the rest is its recorded reason.
const isAbout = (
  entry: Leftover,
  {
    fullName,
    path: file,
    reason,
  }: Pick<RecordedRow, 'fullName' | 'path'> & {reason?: string}
): boolean => {
  const prefix = `${fullName}: `;

  if (entry.path !== file || !entry.summary.startsWith(prefix)) return false;

  const rest = entry.summary.slice(prefix.length);

  return rest === reason || !rest.includes(': ');
};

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
  const unclaimed = ownRows(
    lines(context.effects.readFile(recordedFile(context.runFolder)) ?? ''),
    context.pr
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

// The entries the listed rows do not stand for. Every named test row is listed
// again from `rows`; each row no named entry already holds replaces at most one
// unnamed one, so same-named tests stay separate.
const keptAside = (
  entries: readonly Leftover[],
  {
    claimed,
    rows,
    state,
  }: {
    claimed: ReadonlySet<string>;
    rows: readonly RecordedRow[];
    state: AuditState;
  }
): Leftover[] => {
  const unclaimed = rows.filter((row) => !claimed.has(rowKey(row)));

  return entries.filter((entry) => {
    if (!isWorthinessRow(entry)) return true;

    if (entry.test !== undefined || isUnnamedKept(state, entry)) return false;

    const index = unclaimed.findIndex((row) => isAbout(entry, row));

    if (index === -1) return true;

    unclaimed.splice(index, 1);

    return false;
  });
};

// Rewrites the file without the rows proven judged again, and with this pull
// request's number on each row no one has claimed.
const claimRows = (
  {effects, pr, runFolder}: Pick<FlowContext, 'effects' | 'pr' | 'runFolder'>,
  text: string,
  isSuperseded: (row: RecordedRow) => boolean
): void => {
  const recorded = lines(text);
  const claimed = recorded.flatMap((line) => {
    const row = parseRow(line);

    if (row === undefined || !isOfPullRequest(row, pr)) return [line];

    if (isSuperseded(row)) return [];

    return row.pr === undefined ?
        [JSON.stringify({...(parseJson(line) as object), pr})]
      : [line];
  });

  if (asText(claimed) !== asText(recorded)) {
    effects.writeFile(recordedFile(runFolder), asText(claimed));
  }
};

/**
 * Brings the run's test-value rows up to the tree as it stands: called once,
 * as the run publishes, so a park and a late fix commit are covered too. A row
 * goes only on proof that its test is gone, rewritten or judged again; a prune
 * that fails proves nothing.
 */
export const refreshTestRows = (
  context: Pick<FlowContext, 'pr' | 'state'> & PruneContext
): void => {
  const {effects, pr, runFolder, state} = context;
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
  const missing = missingFrom(ownRows(standing, pr), [
    ...own,
    ...earlier
      .filter(isTestRow)
      .filter((entry) => !supersededKeys.has(keyOf(entry))),
  ]);

  const added = asText(missing.map((entry) => recordedLine(entry, pr)));

  if (standing.length < before.length) {
    effects.writeFile(file, `${asText(standing)}${added}`);
  } else if (added !== '') {
    // Appended, since a file that could not be read may still hold rows. A
    // write cut short can leave the last line without its newline.
    const lineEnd = !!text && !text.endsWith('\n') ? '\n' : '';

    effects.mkdir(runFolder);
    effects.appendFile(file, `${lineEnd}${added}`);
  }

  const {text: after, unread} = pruneRecordedTests(context);

  // The file exists by now, so it could not be read.
  if (after === undefined && (text !== undefined || added !== '')) return;

  const isSuperseded = (row: RecordedRow): boolean =>
    (unread === undefined || unread.includes(row.path)) &&
    isJudgedAgain(state, row);
  const rows = ownRows(lines(after ?? ''), pr).filter(
    (row) => !isSuperseded(row)
  );
  const listed = {
    claimed: new Set(earlier.filter(isTestRow).map(keyOf)),
    rows,
    state,
  };

  state.leftovers = [
    ...keptAside(state.leftovers, listed),
    ...rows.map((row) => asLeftover(row, held)),
  ];
  state.earlierLeftovers = keptAside(earlier, listed);

  // Last, so a write that throws costs no listed row.
  if (after !== undefined) claimRows(context, after, isSuperseded);
};
