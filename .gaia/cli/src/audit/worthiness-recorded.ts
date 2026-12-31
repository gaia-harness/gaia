/**
 * The test-value rows: the tests a worthiness pass left unfixed, each kept in
 * the summary until its test is proven deleted, rewritten or judged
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
import {z} from 'zod';
import {OUT_OF_SCOPE_FALLBACK_FINDING_CLASS} from '../schemas/finding-class.js';
import {WORTHINESS_CLASS_PREFIX} from './record.js';
import type {AuditState, FlowContext, Leftover} from './state.js';
import {isWeakTest} from './state.js';
import {lines, parseJson} from './step-helpers.js';
import {newestRecord} from './tier.js';
import {dropWeakTests, isWeak, isWeakTestOf} from './weak-tests.js';
import {parseRoutes, testOf} from './worthiness-route.js';
import type {JudgedTest} from './worthiness-route.js';
import {
  isTreeAsLeft,
  pruneRecordedTests,
  recordedFile,
  runWorthinessStep,
} from './worthiness.js';
import type {PruneContext} from './worthiness.js';

// The class a recorded row takes when no run gave it a route for the reason it
// now carries: the file keeps the reason, not the verdict that led to it.
const RECORDED_CLASS = `${WORTHINESS_CLASS_PREFIX}residual`;

const recordedRowSchema = z.object({
  fullName: z.string(),
  line: z.int().positive(),
  path: z.string().min(1),
  reason: z.string(),
  signal: z.string(),
  source: z.literal('worthiness'),
});

type RecordedRow = z.infer<typeof recordedRowSchema>;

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

/** Starts a run from the test-value rows this pull request's newest record lists. */
export const seedTestRows = (
  context: Pick<FlowContext, 'effects' | 'mainRoot' | 'pr' | 'state'>
): void => {
  const rows = (newestRecord(context)?.leftovers ?? []).filter(isTestRow);

  context.state.earlierLeftovers = rows;
  context.state.seededTestRows = rows;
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

const summaryOf = ({fullName, reason}: RecordedRow): string =>
  `${fullName}: ${reason}`;

type RowSources = {
  earlier: readonly TestRow[];
  /** The tests this run sent to the evaluator. */
  newVerdictKeys: ReadonlySet<string>;
  own: readonly TestRow[];
};

// A row keeps the class an earlier run gave it, so its debt key holds when this
// run routes the same verdict differently. The run cannot always tell a new
// verdict from a stored one (an earlier run may have stored it and then failed),
// but a verdict brings its reason, so a class goes only beside the reason it
// came with. The recorded class names no verdict, so it stands beside any.
const classOf = (
  row: RecordedRow,
  {earlier, newVerdictKeys, own}: RowSources
): string => {
  const key = rowKey(row);
  const isRecordedClassHeld = earlier.some(
    (entry) => entry.class === RECORDED_CLASS && keyOf(entry) === key
  );

  if (isRecordedClassHeld) return RECORDED_CLASS;

  const held =
    newVerdictKeys.has(key) ? [...own, ...earlier] : [...earlier, ...own];

  return (
    held.find(
      (entry) => keyOf(entry) === key && entry.summary === summaryOf(row)
    )?.class ?? RECORDED_CLASS
  );
};

// The commit this run counted the row's line in; unknown for an earlier run's
// row, or one the prune moved to another line.
const raisedAtOf = (
  row: RecordedRow,
  own: readonly TestRow[]
): string | undefined =>
  own.find((entry) => keyOf(entry) === rowKey(row) && entry.line === row.line)
    ?.raisedAt;

const asLeftover = (row: RecordedRow, sources: RowSources): Leftover => {
  const raisedAt = raisedAtOf(row, sources.own);

  return {
    class: classOf(row, sources),
    line: row.line,
    path: row.path,
    ...(raisedAt === undefined ? {} : {raisedAt}),
    summary: summaryOf(row),
    test: {fullName: row.fullName, signal: row.signal},
  };
};

// A run that parked before its last pass has no row yet for a weak test it
// found itself. One whose fix left the test's text as it was is still weak.
const unchangedWeakRows = (context: PruneContext): TestRow[] => {
  const {findings, firstRoute, judgedTests} = context.state;
  const fixed = findings.filter(
    (finding) => finding.outcome === 'fixed' && isWeakTest(finding)
  );

  // A tree the run did not leave may not hold the pushed rewrite.
  if (fixed.length === 0 || !isTreeAsLeft(context)) return [];

  const current =
    parseRoutes(
      runWorthinessStep(context, 'route', [
        '--root',
        context.root,
        '--run-folder',
        context.runFolder,
      ])
    )?.elements ?? [];
  const signals = new Set(current.map((element) => testOf(element)));

  return fixed.flatMap((finding): TestRow[] => {
    // Only a standing weak verdict: a later pass keeps a rewritten test at its
    // new signal with none.
    const judged = (judgedTests ?? firstRoute ?? []).find(
      (known: JudgedTest) => isWeak(known) && isWeakTestOf(finding, known)
    );

    if (judged === undefined || !signals.has(testOf(judged))) return [];

    return [
      {
        class: `${WORTHINESS_CLASS_PREFIX}fix`,
        line: Math.max(judged.firstLine ?? 1, 1),
        path: judged.file,
        summary: `${judged.fullName}: ${judged.artifact ?? 'fix'}`,
        test: {fullName: judged.fullName, signal: judged.signal},
      },
    ];
  });
};

/**
 * Brings the run's test-value rows up to the tree as it stands: called once,
 * as the run publishes, so a park and a late fix commit are covered too. A row
 * goes only on proof that its test is gone, rewritten or judged again; a prune
 * that fails proves nothing.
 */
export const refreshTestRows = (context: PruneContext): void => {
  const {effects, runFolder, state} = context;
  const file = recordedFile(runFolder);
  const text = effects.readFile(file);
  const before = lines(text ?? '');
  const earlier = state.earlierLeftovers ?? [];
  const listedKeys = new Set(state.leftovers.filter(isTestRow).map(keyOf));

  state.leftovers = [
    ...state.leftovers,
    ...unchangedWeakRows(context).filter(
      (entry) => !listedKeys.has(keyOf(entry))
    ),
  ];

  const held = [...state.leftovers, ...earlier].filter(isTestRow);

  if (before.length === 0 && held.length === 0) return;

  const judgedKeys = (isWanted: (judged: JudgedTest) => boolean): Set<string> =>
    new Set(
      (state.judgedTests ?? [])
        .filter(isWanted)
        .map((judged) => testKey(judged.file, judged.fullName, judged.signal))
    );
  const keptKeys = judgedKeys(({route}) => route === 'keep');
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

  const {text: after, unread} = pruneRecordedTests(context);

  // The file exists by now, so it could not be read.
  if (after === undefined && (text !== undefined || added !== '')) return;

  const recorded = lines(after ?? '');
  const current = recorded.filter((line) => {
    const row = parseRow(line);

    return (
      row === undefined ||
      unread?.includes(row.path) === false ||
      !isJudgedAgain(state, row)
    );
  });

  const sources: RowSources = {
    earlier: earlier.filter(isTestRow),
    newVerdictKeys: judgedKeys(({isNewVerdict}) => !!isNewVerdict),
    own,
  };

  state.leftovers = [
    ...state.leftovers.filter((entry) => !isWorthinessRow(entry)),
    ...parseRows(current).map((row) => asLeftover(row, sources)),
  ];
  state.earlierLeftovers = earlier.filter((entry) => !isWorthinessRow(entry));

  const listed = state.leftovers.filter(isTestRow);

  // A run that parked before its last pass still holds the finding as fixed.
  dropWeakTests(
    {state},
    (finding) =>
      finding.outcome === 'fixed' &&
      listed.some((entry) =>
        isWeakTestOf(finding, {
          file: entry.path,
          fullName: entry.test.fullName,
        })
      )
  );

  // Last, so a write that throws costs no listed row.
  if (current.length < recorded.length)
    effects.writeFile(file, asText(current));
};
