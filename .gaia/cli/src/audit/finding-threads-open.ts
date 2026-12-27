/** Opens a review thread for each finding that has none, on the line it is about. */
import {randomUUID} from 'node:crypto';
import {isInDiff, pullRequestLines} from './finding-threads-anchor.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {postReview} from './finding-threads-github.js';
import {markedText, saveThreads, securityTest} from './finding-threads-run.js';
import type {ThreadsRun} from './finding-threads-run.js';
import type {FindingThread} from './finding-threads-store.js';
import {
  findingText,
  keyedMarker,
  PLAIN_MARKER,
  reviewText,
} from './finding-threads-text.js';
import {shownModel} from './model-name.js';
import {statedProblem} from './run-security.js';
import type {Finding} from './state.js';
import {PR_BODY_FILE} from './state.js';

/** A finding with all a thread needs to sit on its line. */
type Placed = {
  file: string;
  finding: Finding;
  line: number;
  raisedAt: string;
};

const placedIn = (
  {context, linesAt}: ThreadsRun,
  {effects, onFailure}: ThreadsGitHub,
  finding: Finding
): Placed[] => {
  const {file: cited, line, raisedAt, trackedFile: file} = finding;

  if (
    cited === PR_BODY_FILE ||
    file === undefined ||
    line === undefined ||
    raisedAt === undefined
  ) {
    return [];
  }

  if (!linesAt.has(raisedAt)) {
    const read = pullRequestLines({...context, effects}, raisedAt);

    if (read === undefined) {
      onFailure('read the pull request diff', `git gave none at ${raisedAt}`);
    }

    linesAt.set(raisedAt, read);
  }

  const lines = linesAt.get(raisedAt);

  return lines !== undefined && isInDiff(lines, file, line) ?
      [{file, finding, line, raisedAt}]
    : [];
};

// The kinds of the calls that find: the code review, the pull request review
// and the wording check.
const FINDING_KINDS = new Set(['pr-review', 'prose-check', 'review']);

const findingModels = (
  {calls, machineryRoot}: ThreadsRun['context'],
  {effects}: ThreadsGitHub
): string[] => [
  ...new Set(
    calls
      .filter(({kind}) => FINDING_KINDS.has(kind))
      .map(({model}) => shownModel({effects, machineryRoot}, model))
      .filter((model) => model !== undefined)
  ),
];

const postBatch = async (
  run: ThreadsRun,
  github: ThreadsGitHub,
  {
    commit,
    isEnded,
    placed,
  }: {commit: string; isEnded: boolean; placed: readonly Placed[]}
): Promise<void> => {
  // Asked here, right before the post: a published comment stays public.
  const isSecurityNow = securityTest(run.context);
  const opening = placed
    .filter(({finding}) => !isSecurityNow(finding))
    .flatMap((entry) => {
      const key = randomUUID().replaceAll('-', '');
      const body = markedText(run, github, {
        marker: keyedMarker(key),
        text: findingText(entry.finding),
      });

      return body === undefined ? [] : [{...entry, body, key}];
    });

  if (opening.length === 0) return;

  // Kept before the post, so that one whose answer is lost is found by its keys
  // and never posted twice.
  const threads = opening.map(({file, finding, key, line, raisedAt}) => {
    const problem = statedProblem(finding.summary);
    const thread: FindingThread = {
      file,
      isResolved: false,
      isSecurity: false,
      key,
      line,
      problem,
      raisedAt,
      said: 'found',
      shownProblem: problem,
    };

    run.known.set(finding, thread);

    return thread;
  });

  run.threads.push(...threads);
  saveThreads(run, github);

  const text = reviewText({
    count: opening.length,
    isEnded,
    isFirst: !run.hasPosted,
    models: run.hasPosted ? [] : findingModels(run.context, github),
  });
  const reviewId = await postReview(github, run.context.pullRequestId, {
    body: `${PLAIN_MARKER}\n${text}`,
    comments: opening.map(({body, file, line}) => ({body, line, path: file})),
    commit,
  });

  if (reviewId === undefined) return;

  run.hasPosted = true;

  for (const thread of threads) thread.reviewId = reviewId;

  saveThreads(run, github);
};

/** Opens the threads the findings still lack, as one review for each commit they were raised on. */
export const openThreads = async (
  run: ThreadsRun,
  github: ThreadsGitHub,
  isEnded = false
): Promise<void> => {
  const {context, known, linesAt} = run;

  const placed = context.state.findings
    .filter((finding) => !known.has(finding))
    .flatMap((finding) => placedIn(run, github, finding));

  // A diff git could not give is read again at the next look.
  for (const [commit, lines] of linesAt) {
    if (lines === undefined) linesAt.delete(commit);
  }

  for (const commit of new Set(placed.map(({raisedAt}) => raisedAt))) {
    // eslint-disable-next-line no-await-in-loop -- a person can post one review at a time
    await postBatch(run, github, {
      commit,
      isEnded,
      placed: placed.filter(({raisedAt}) => raisedAt === commit),
    });
  }
};
