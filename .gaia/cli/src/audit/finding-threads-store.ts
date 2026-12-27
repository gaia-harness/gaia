/**
 * The local file that finds a finding's review thread on the pull request
 * again, in the same run or a later one. It sits in the protected audit folder,
 * which Claude's own tools cannot write, so what the audit says on a thread
 * never comes from the thread itself.
 */
import {z} from 'zod';
import path from 'node:path';
import {lineAt} from './line-shift.js';
import {isAbsent, recordDirectory} from './record.js';
import {comparableFile, statedProblem} from './run-security.js';
import type {Finding, FlowContext} from './state.js';
import {parseJson} from './step-helpers.js';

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
  /** The problem as the thread's own text states it. */
  shownProblem: z.string(),
  /** The GraphQL id replies and resolving take, once GitHub's threads were read. */
  threadId: z.string().optional(),
});

export type FindingThread = z.infer<typeof threadSchema>;

const threadFileSchema = z.object({
  schema: z.literal(1),
  threads: z.array(threadSchema),
});

type StoreContext = Pick<FlowContext, 'effects' | 'mainRoot' | 'pr'>;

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

  return kept.success ? kept.data.threads : undefined;
};

export const writeThreads = (
  context: StoreContext,
  threads: readonly FindingThread[]
): void => {
  context.effects.mkdir(recordDirectory(context.mainRoot));
  context.effects.writeFile(
    threadsFile(context),
    `${JSON.stringify({schema: 1, threads}, null, 2)}\n`
  );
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

const isSettled = ({outcome}: Finding): boolean =>
  settledOutcomes.includes(outcome);

/**
 * Whether `finding` is the defect of a thread that `holders` already have,
 * raised again. Once all of them are settled, its words or its line say so.
 * While one is open it takes both, on that holder's line: the same words on
 * another line are a second defect.
 */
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

/**
 * The thread of each finding that has one. A thread goes to one finding: the
 * one `known` gives it, while that finding is still in the run, else one in its
 * file that states its problem, else one on its line. Words come first, since
 * two defects can share a line, and an exact match of both before either. An id
 * never matches: a later run can give it to a different finding.
 *
 * An unsettled finding with no thread of its own also gets one it raises again
 * (`isRaisedAgain`), and the earlier finding keeps it too, so that no second
 * thread is opened for either. Settled findings come first in the result: the
 * last finding of a thread is the one it speaks for.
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

  for (const finding of findings) {
    if (!matched.has(finding) && !isSettled(finding)) {
      take(
        finding,
        threads.find(
          (thread) =>
            taken.has(thread) &&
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

  const bySettled = [
    ...findings.filter((finding) => isSettled(finding)),
    ...findings.filter((finding) => !isSettled(finding)),
  ];

  return new Map(
    bySettled.flatMap((finding) => {
      const thread = matched.get(finding);

      return thread === undefined ? [] : [[finding, thread] as const];
    })
  );
};
