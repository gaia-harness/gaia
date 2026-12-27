/**
 * The local file that finds a finding's review thread on the pull request
 * again, in the same run or a later one. It sits in the protected audit folder,
 * which Claude's own tools cannot write, so what the audit says on a thread
 * never comes from the thread itself.
 */
import {z} from 'zod';
import path from 'node:path';
import {lineAt} from './line-shift.js';
import {recordDirectory} from './record.js';
import {statedProblem} from './run-security.js';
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
  findingId: z.string(),
  isResolved: z.boolean(),
  /** Never unset: a finding marked security once gets no word on its thread again. */
  isSecurity: z.boolean(),
  /** The random key the opening comment hides, which matches it to this entry. */
  key: z.string(),
  line: z.number().int(),
  /** The problem as findings compare it (`statedProblem`). */
  problem: z.string(),
  /** The commit `line` counts in. */
  raisedAt: z.string(),
  /** The REST id of the review that opened it. */
  reviewId: z.number().int(),
  said: z.literal(threadStatements),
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
    return context.effects.run('test', ['!', '-e', file]).exitCode === 0 ?
        []
      : undefined;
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

const isSameProblem = (thread: FindingThread, finding: Finding): boolean =>
  thread.problem !== '' && thread.problem === statedProblem(finding.summary);

const isSameLine = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  thread: FindingThread,
  finding: Finding
): boolean =>
  finding.line !== undefined &&
  lineAt(context, thread, finding.raisedAt) === finding.line;

/**
 * The thread of each finding that has one. A thread stands for one finding: the
 * one `known` gives it, while that finding is still in the run, else one in its
 * file that states its problem, else one on its line. Words come first, since
 * two defects can share a line, and an exact match of both before either. An id
 * never matches: a later run can give it to a different finding.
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
      isSameProblem(thread, finding) && isSameLine(context, thread, finding),
    isSameProblem,
    (thread, finding) => isSameLine(context, thread, finding),
  ];

  for (const isMatch of passes) {
    for (const finding of findings) {
      if (!matched.has(finding)) {
        take(
          finding,
          threads.find(
            (thread) =>
              !taken.has(thread) &&
              thread.file === finding.trackedFile &&
              isMatch(thread, finding)
          )
        );
      }
    }
  }

  return matched;
};
