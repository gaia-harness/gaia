/**
 * The local file that finds a finding's review thread on the pull request
 * again, in the same run or a later one. It sits in the protected audit folder,
 * which Claude's own tools cannot write, so what the audit says on a thread
 * never comes from the thread itself.
 */
import {z} from 'zod';
import path from 'node:path';
import {splitZStream} from '../util/git-z.js';
import {lineAt} from './line-shift.js';
import {isAbsent, recordDirectory} from './record.js';
import {comparableFile, statedProblem} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {git, parseJson} from './step-helpers.js';

/** What the audit last said on a thread; `found` is its opening comment. */
const threadStatements = [
  'accepted',
  'disputed',
  'fixed',
  'found',
  'gone',
  'left',
  'raised-again',
  'refuted',
] as const;

const threadSchema = z.object({
  /** The opening comment's REST id, once GitHub's threads were read. */
  commentId: z.number().int().optional(),
  /** The whole problems whose first sentences the thread's text gave before `shownProblem`. */
  earlierProblems: z.array(z.string()).optional(),
  file: z.string(),
  isResolved: z.boolean(),
  /** Never unset: a finding marked security once gets no word on its thread again. */
  isSecurity: z.boolean(),
  /** The random key the opening comment hides, which matches it to this entry. */
  key: z.string(),
  line: z.number().int(),
  /** The problem as its finding last stated it, in the form findings compare (`statedProblem`). */
  problem: z.string(),
  /** The commit `line` counts in. */
  raisedAt: z.string(),
  /** The REST id of the review that opened it; none until GitHub is known to hold it. */
  reviewId: z.number().int().optional(),
  said: z.literal(threadStatements),
  /** The whole problem whose first sentence the thread's text last gave. */
  shownProblem: z.string(),
  /** The GraphQL id replies and resolving take, once GitHub's threads were read. */
  threadId: z.string().optional(),
  /** A reply GitHub gave no answer to, held until its review is known to be sent or gone. */
  unconfirmed: z
    .object({review: z.string(), said: z.literal(threadStatements)})
    .optional(),
});

export type FindingThread = z.infer<typeof threadSchema>;

const threadFileSchema = z.object({
  schema: z.literal(1),
  threads: z.array(threadSchema),
});

type StoreContext = Pick<FlowContext, 'effects' | 'mainRoot' | 'pr'>;

// Each entry as its run last read or wrote it, which tells that run's own
// changes from what another run on the pull request has written since.
const lastSaved = new WeakMap<FindingThread, FindingThread>();

const remember = (thread: FindingThread): void => {
  lastSaved.set(thread, structuredClone(thread));
};

// Gives `thread` each field of `disk` that its own run did not change.
const takeNewer = (thread: FindingThread, disk: FindingThread): void => {
  const base = lastSaved.get(thread);

  if (base === undefined) return;

  const isSecurity = thread.isSecurity || disk.isSecurity;
  // `line` counts in the commit `raisedAt`, so the two are taken or kept together.
  const isMoved =
    thread.line !== base.line || thread.raisedAt !== base.raisedAt;
  const fields = new Set(
    [thread, disk].flatMap(
      (entry) => Object.keys(entry) as (keyof FindingThread)[]
    )
  );

  for (const field of fields) {
    const isKeptPair = isMoved && (field === 'line' || field === 'raisedAt');

    if (
      !isKeptPair &&
      JSON.stringify(thread[field]) === JSON.stringify(base[field])
    ) {
      if (disk[field] === undefined) delete thread[field];
      else Object.assign(thread, {[field]: disk[field]});
    }
  }

  thread.isSecurity = isSecurity;
};

/** Where the pull request's threads are kept. */
export const threadsFile = ({
  mainRoot,
  pr,
}: Pick<StoreContext, 'mainRoot' | 'pr'>): string =>
  path.join(recordDirectory(mainRoot), `threads-${pr}.json`);

/**
 * The pull request's threads, none when it has no file. Undefined for a file
 * that is there and cannot be read: a caller that took it for none would open a
 * second thread for each finding.
 */
export const readThreads = (
  context: StoreContext
): FindingThread[] | undefined => {
  const file = threadsFile(context);
  const text = context.effects.readFile(file);

  if (text === undefined) {
    return isAbsent(context.effects, file) ? [] : undefined;
  }

  const kept = threadFileSchema.safeParse(parseJson(text));

  if (!kept.success) return undefined;

  for (const thread of kept.data.threads) remember(thread);

  return kept.data.threads;
};

/**
 * Writes `threads` over their own entries. Another run on the pull request may
 * have written since this one read the file: each field this run did not change
 * is taken into `threads` from there, a security mark stays on either way, and
 * entries it added stay, except a `dropped` one still with no review.
 */
export const writeThreads = (
  context: StoreContext,
  threads: readonly FindingThread[],
  dropped: ReadonlySet<string> = new Set()
): void => {
  const file = threadsFile(context);

  context.effects.mkdir(recordDirectory(context.mainRoot));
  context.effects.exclusively(`${file}.lock`, () => {
    const kept = readThreads(context);

    if (kept === undefined) {
      throw new Error('the local thread file cannot be read');
    }

    for (const thread of threads) {
      const disk = kept.find(({key}) => key === thread.key);

      if (disk !== undefined) takeNewer(thread, disk);
    }

    const held = new Set(threads.map(({key}) => key));
    const others = kept.filter(
      ({key, reviewId}) =>
        !held.has(key) && !(dropped.has(key) && reviewId === undefined)
    );

    context.effects.writeFile(
      file,
      `${JSON.stringify({schema: 1, threads: [...threads, ...others]}, null, 2)}\n`
    );

    for (const thread of threads) remember(thread);
  });
};

// A finding taken from a record or an accept has only the path it cites. The
// thread's is a tracked one, whose own `a/` or `b/` folder is never cut.
const isInFile = (
  {file}: FindingThread,
  {file: cited, trackedFile}: Pick<Finding, 'file' | 'trackedFile'>
): boolean =>
  trackedFile === undefined ?
    cited === file || comparableFile(cited) === file
  : trackedFile === file;

/** Whether `finding` states the thread's problem in the thread's file. */
export const isAbout = (
  thread: FindingThread,
  finding: Pick<Finding, 'file' | 'summary' | 'trackedFile'>
): boolean =>
  isInFile(thread, finding) &&
  thread.problem !== '' &&
  thread.problem === statedProblem(finding.summary);

const isSameLine = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  thread: FindingThread,
  finding: Finding
): boolean =>
  finding.line !== undefined &&
  isInFile(thread, finding) &&
  lineAt(context, thread, finding.raisedAt) === finding.line;

// subset of .gaia/cli/src/audit/state.ts#findingOutcomes
const settledOutcomes: readonly Finding['outcome'][] = [
  'disputed',
  'fixed',
  'refuted',
];

/** Whether nothing of a finding is left to repair. */
export const isSettled = ({outcome}: Finding): boolean =>
  settledOutcomes.includes(outcome);

// While a holder is open, the same words on another line are a second defect.
const isRaisedAgain = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  {
    finding,
    holders,
    thread,
  }: {finding: Finding; holders: readonly Finding[]; thread: FindingThread}
): boolean => {
  if (holders.every(isSettled)) {
    return isAbout(thread, finding) || isSameLine(context, thread, finding);
  }

  return (
    isAbout(thread, finding) &&
    holders.some(
      ({line, raisedAt}) =>
        line !== undefined &&
        raisedAt !== undefined &&
        isSameLine(context, {...thread, line, raisedAt}, finding)
    )
  );
};

// The path `file` of commit `from` has at `to`, when git shows it renamed.
const renamedTo = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  {file, from, to}: {file: string; from: string; to: string}
): string | undefined => {
  const diff = git(
    context,
    'diff',
    '--name-status',
    '-z',
    '--find-renames',
    '-l1000',
    '--no-relative',
    '--diff-filter=R',
    from,
    to
  );

  if (diff.exitCode !== 0) return undefined;

  // A score, the old path and the new one for each rename.
  const fields = splitZStream(diff.stdout);
  const old = fields.findIndex(
    (field, index) => index % 3 === 1 && field === file
  );

  return old === -1 ? undefined : fields[old + 1];
};

// Whether `finding` states the thread's problem in the file its own was renamed
// to. A thread it does is moved to that file.
const isMovedTo = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  thread: FindingThread,
  {raisedAt, summary, trackedFile}: Finding
): boolean => {
  const isMoved =
    raisedAt !== undefined &&
    trackedFile !== undefined &&
    thread.problem !== '' &&
    thread.problem === statedProblem(summary) &&
    thread.raisedAt !== raisedAt &&
    renamedTo(context, {
      file: thread.file,
      from: thread.raisedAt,
      to: raisedAt,
    }) === trackedFile;

  if (isMoved) thread.file = trackedFile;

  return isMoved;
};

/**
 * The thread of each finding that has one. A thread goes to one finding: the
 * one `known` gives it, while that finding is still in the run, else one in its
 * file that states its problem, else one on its line. Words come first, since
 * two defects can share a line, and an exact match of both before either. An id
 * never matches: a later run can give it to a different finding.
 *
 * A finding with no thread of its own also gets one it raises again
 * (`isRaisedAgain`), a settled one only once that thread is resolved and only
 * in its own words, since its reply does not state its problem. The earlier
 * finding keeps the thread too, so that no second thread is opened for either.
 * A thread with no review may not be on the pull
 * request, so only its own words share it. Settled findings come first in the
 * result: the last finding of a thread is the one it speaks for.
 *
 * A thread whose file git shows renamed since it was raised is found by its
 * words under the new path, and its `file` is moved there.
 */
export const matchThreads = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  {
    findings,
    known,
    threads,
  }: {
    findings: readonly Finding[];
    known: ReadonlyMap<Finding, FindingThread>;
    threads: readonly FindingThread[];
  }
): Map<Finding, FindingThread> => {
  const matched = new Map<Finding, FindingThread>();
  const taken = new Set<FindingThread>();

  const take = (finding: Finding, thread: FindingThread | undefined): void => {
    if (thread === undefined) return;

    matched.set(finding, thread);
    taken.add(thread);
  };

  for (const finding of findings) take(finding, known.get(finding));

  const passes: ((thread: FindingThread, finding: Finding) => boolean)[] = [
    (thread, finding) =>
      isAbout(thread, finding) && isSameLine(context, thread, finding),
    isAbout,
    (thread, finding) => isSameLine(context, thread, finding),
    (thread, finding) => isMovedTo(context, thread, finding),
  ];

  for (const isMatch of passes) {
    for (const finding of findings) {
      if (!matched.has(finding)) {
        take(
          finding,
          threads.find(
            (thread) => !taken.has(thread) && isMatch(thread, finding)
          )
        );
      }
    }
  }

  const bySettled = [
    ...findings.filter((finding) => isSettled(finding)),
    ...findings.filter((finding) => !isSettled(finding)),
  ];

  // Settled first, so that an open one is judged against every settled holder.
  for (const finding of bySettled) {
    if (!matched.has(finding)) {
      take(
        finding,
        threads.find(
          (thread) =>
            taken.has(thread) &&
            (!isSettled(finding) ||
              (thread.isResolved && isAbout(thread, finding))) &&
            (thread.reviewId !== undefined || isAbout(thread, finding)) &&
            isRaisedAgain(context, {
              finding,
              holders: findings.filter(
                (holder) => matched.get(holder) === thread
              ),
              thread,
            })
        )
      );
    }
  }

  return new Map(
    bySettled.flatMap((finding) => {
      const thread = matched.get(finding);

      return thread === undefined ? [] : [[finding, thread] as const];
    })
  );
};
