// gaia-line-limit: exempt until this file is split
/** The run's review: which findings get a line comment, and its post with the first findings or at the end. */
import {randomUUID} from 'node:crypto';
import {
  collapseEarlier,
  editReview,
  findReview,
  postEarlyReview,
  postSummaryReview,
} from './audit-review.js';
import type {LineComment, ReviewTarget} from './audit-review.js';
import {renderEarlyBody} from './comment-early.js';
import {fittedBody} from './comment-fit.js';
import {isInDiff, pullRequestLines} from './finding-threads-anchor.js';
import {lookUpIds} from './finding-threads-answer.js';
import type {ThreadsGitHub} from './finding-threads-api.js';
import {commentOfRun, earlyLinks} from './finding-threads-links.js';
import {markedText, saveThreads, securityTest} from './finding-threads-run.js';
import type {Opening, ThreadsRun} from './finding-threads-run.js';
import {findingText, keyedMarker, runMarker} from './finding-threads-text.js';
import {lineAt} from './line-shift.js';
import {shownModel} from './model-name.js';
import type {CommentOf} from './row-links.js';
import {statedProblem} from './run-security.js';
import type {Finding} from './state.js';
import {PR_BODY_FILE} from './state.js';

type Placed = Omit<Opening, 'thread'>;

// Each finding on a line of the pull request's diff, at the commit the run
// started from: a review takes one commit, and one bad line refuses it whole.
const placedIn = (
  run: ThreadsRun,
  {effects, onFailure}: ThreadsGitHub,
  findings: readonly Finding[]
): Placed[] => {
  const context = {...run.context, effects};
  const {preAuditHead} = context;
  const cited = findings.flatMap((finding) => {
    const {file, line, raisedAt, trackedFile} = finding;

    if (file === PR_BODY_FILE || trackedFile === undefined) return [];

    const shifted = lineAt(
      context,
      {file: trackedFile, line, raisedAt},
      preAuditHead
    );

    return shifted === undefined ?
        []
      : [{file: trackedFile, finding, line: shifted}];
  });

  if (cited.length === 0) return [];

  run.lines ??= pullRequestLines(context, preAuditHead);

  const {lines} = run;

  if (lines === undefined) {
    onFailure('read the pull request diff', `git gave none at ${preAuditHead}`);

    return [];
  }

  return cited.filter(({file, line}) => isInDiff(lines, file, line));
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

// Gives each placed finding with no thread an entry in the local file. It is
// kept before the post, so that one whose answer is lost is found by its key.
const openEntries = (run: ThreadsRun, placed: readonly Placed[]): void => {
  for (const entry of placed) {
    const {file, finding, line} = entry;

    if (!run.known.has(finding)) {
      const problem = statedProblem(finding.summary);
      const thread: Opening['thread'] = {
        file,
        isResolved: false,
        isSecurity: false,
        key: randomUUID().replaceAll('-', ''),
        line,
        problem,
        raisedAt: run.context.preAuditHead,
        said: 'found',
        shownProblem: problem,
      };

      run.known.set(finding, thread);
      run.threads.push(thread);
      run.opening.push({...entry, thread});
    }
  }
};

// Takes the entries `isDropped` holds for off the run: they are on no pull request.
const dropEntries = (
  run: ThreadsRun,
  isDropped: (opening: Opening) => boolean
): void => {
  const gone = new Set(
    run.opening.filter(isDropped).map(({thread}) => {
      run.dropped.add(thread.key);

      return thread;
    })
  );

  run.opening = run.opening.filter(({thread}) => !gone.has(thread));
  run.threads = run.threads.filter((thread) => !gone.has(thread));

  for (const [finding, thread] of run.known) {
    if (gone.has(thread)) run.known.delete(finding);
  }
};

// The line comments of the entries still to be posted. Security is asked here,
// right before the post: a published comment stays public.
const openingComments = (
  run: ThreadsRun,
  github: ThreadsGitHub
): LineComment[] => {
  const isSecurityNow = securityTest(run.context);
  const bodies = new Map(
    run.opening.flatMap((opening) => {
      const {finding, thread} = opening;
      const body =
        thread.isSecurity || isSecurityNow(finding) ?
          undefined
        : markedText(run, github, {
            marker: keyedMarker(thread.key),
            text: findingText(finding),
          });

      return body === undefined ? [] : [[opening, body] as const];
    })
  );

  dropEntries(run, (opening) => !bodies.has(opening));
  saveThreads(run, github);

  return [...bodies].map(([{file, finding, line, thread}, body]) => {
    thread.shownProblem = statedProblem(finding.summary);

    return {body, line, path: file};
  });
};

// Records that the entries still to be posted are on the pull request.
const confirmEntries = (
  run: ThreadsRun,
  github: ThreadsGitHub,
  reviewId: number
): void => {
  if (run.opening.length === 0) return;

  for (const {thread} of run.opening) thread.reviewId = reviewId;

  run.opening = [];
  saveThreads(run, github);
};

// Takes up the ids of the threads the posted review opened.
const settlePosted = (
  run: ThreadsRun,
  {github, review: {posted}}: ReviewTarget
): void => {
  if (posted === undefined) return;

  confirmEntries(run, github, posted.id);
  lookUpIds(run, github);
};

// Adds the links to the comments a post opened, whose ids only the post gives.
// `relink` gives the body with them, or undefined when it may not be posted. Any
// failure leaves the posted body, whose rows have no link. True when the linked
// body replaced it.
const linkComments = (
  target: ReviewTarget,
  relink: () => string | undefined
): boolean => {
  try {
    const body = relink();
    const failure =
      body === undefined ?
        'the linked text cannot be posted'
      : editReview(target, body);

    if (failure === undefined) return true;

    target.github.onFailure('link the line comments', failure);
  } catch (error: unknown) {
    target.github.onFailure('link the line comments', String(error));
  }

  return false;
};

/**
 * Posts the run's review before its first fix, once a finding sits on a line of
 * the diff. One try: GitHub may hold a review it gave no answer for.
 */
export const openReview = (run: ThreadsRun, target: ReviewTarget): void => {
  const {context} = run;
  const {github, review} = target;

  // A stopped run still reaches here: the challengers' step syncs in a
  // `finally`, and this post is a call nothing else refuses.
  if (
    github.effects.isStopped?.() === true ||
    review.posted !== undefined ||
    review.isUnanswered ||
    context.state.fixes.length > 0
  ) {
    return;
  }

  const {findings, tier} = context.state;
  const isSecurityNow = securityTest(context);
  const visible = findings.filter((finding) => !isSecurityNow(finding));
  const placed = placedIn(run, github, visible);

  if (placed.length === 0) return;

  const links = earlyLinks(run, github);

  // Undefined when the text may not be posted: it could not be checked, or no
  // cut makes it fit.
  const render = (): string | undefined => {
    const text = fittedBody(
      (cut) => ({
        text:
          markedText(run, github, {
            marker: runMarker(review.key),
            text: renderEarlyBody({
              findings: visible,
              hiddenCount: findings.length - visible.length,
              links: links && {...links, cut},
              models: findingModels(context, github),
              tier,
            }),
          }) ?? '',
      }),
      ['none', 'left']
    )?.body.text;

    return text === '' ? undefined : text;
  };
  const body = render();

  // Before the body check: the review posted at the end still carries their
  // line comments when this one is not posted.
  openEntries(run, placed);

  if (body === undefined) return;

  const comments = openingComments(run, github);

  if (postEarlyReview(target, {body, comments, commit: context.preAuditHead})) {
    settlePosted(run, target);
    linkComments(target, render);
    collapseEarlier(target);
  }
};

/** How a run's summary is written; `run` is absent when its threads cannot be read. */
export type SummaryPost = {
  /** The run was cut short, so it opens no thread. */
  isInterrupted: boolean;
  /** The summary as GitHub gets it, its rows linked to the line comments `commentOf` finds; `isWithheld` when `text` is only a placeholder. Asked again once a post opened more. */
  render: (commentOf: CommentOf) => {isWithheld: boolean; text: string};
  run?: ThreadsRun;
};

// Runs a step on the threads alone, whose failure is logged and leaves the
// summary to be posted.
const unlessThreadsFail = <Result>(
  github: ThreadsGitHub,
  step: () => Result
): Result | undefined => {
  try {
    return step();
  } catch (error: unknown) {
    github.onFailure('update the threads', String(error));

    return undefined;
  }
};

// The line comments a review posted at the end opens: those the early post did
// not land, or, when no fix has begun, every finding's.
const lateComments = (
  {isInterrupted, run}: SummaryPost,
  github: ThreadsGitHub
): LineComment[] => {
  if (run === undefined || isInterrupted) return [];

  const {findings, fixes} = run.context.state;

  if (fixes.length === 0) {
    const isSecurityNow = securityTest(run.context);

    openEntries(
      run,
      placedIn(
        run,
        github,
        findings.filter((finding) => !isSecurityNow(finding))
      )
    );
  }

  return run.opening.length === 0 ? [] : openingComments(run, github);
};

// Posts the review of a run that has none, with the line comments it can. True
// when the body GitHub then holds is a withheld one.
const postLate = (target: ReviewTarget, post: SummaryPost): boolean => {
  const {github} = target;
  const {isInterrupted, render, run} = post;
  const comments =
    unlessThreadsFail(github, () => lateComments(post, github)) ?? [];
  const posted = render(commentOfRun(run));
  const hasComments = postSummaryReview(target, {
    body: posted.text,
    comments,
    commit: run?.context.preAuditHead ?? '',
  });

  if (run === undefined) return posted.isWithheld;

  if (hasComments) {
    unlessThreadsFail(github, () => {
      settlePosted(run, target);
    });

    const isLinked = linkComments(target, () => {
      const linked = render(commentOfRun(run));

      return linked.isWithheld ? undefined : linked.text;
    });

    return posted.isWithheld && !isLinked;
  }

  if (!isInterrupted && run.opening.length > 0) {
    unlessThreadsFail(github, () => {
      dropEntries(run, () => true);
      saveThreads(run, github);
    });
  }

  return posted.isWithheld;
};

/**
 * Replaces the body of the run's review by its summary, or posts the review
 * when there is none. Throws when the summary is not on the pull request.
 * True when the body the pull request then holds is a withheld one.
 */
export const writeSummary = (
  target: ReviewTarget,
  post: SummaryPost
): boolean => {
  const {github, review} = target;
  const {render, run} = post;
  let isWithheld: boolean;

  findReview(target);

  if (review.posted === undefined) {
    isWithheld = postLate(target, post);
  } else {
    if (run !== undefined) {
      unlessThreadsFail(github, () => {
        settlePosted(run, target);
      });
    }

    const body = render(commentOfRun(run));
    const failure = editReview(target, body.text);

    if (failure !== undefined) {
      throw new Error(`posting the audit summary failed: ${failure}`);
    }

    ({isWithheld} = body);
  }

  collapseEarlier(target);

  return isWithheld;
};
