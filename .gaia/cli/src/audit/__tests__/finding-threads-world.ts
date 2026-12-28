/** A pull request whose findings get threads: the run's state, a GitHub in memory, and a diff of lines 1 to 50 of each file, one of them in a real top-level `a/` folder. */
import type {AuditSummary} from '../comment.js';
import {SUMMARY_MARKER} from '../comment.js';
import type {FindingThreads} from '../finding-threads.js';
import {createFindingThreads} from '../finding-threads.js';
import type {CommentOf} from '../row-links.js';
import type {AuditState, Finding, ModelCallRecord} from '../state.js';
import {emptyAuditState} from '../state.js';
import {finding, summary} from './comment-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {argvOf, fakeEffects, ok} from './fake-effects.js';
import {readEvents} from './gate-events.js';
import {isGh} from './publish-world.js';
import type {FakeGitHub} from './threads-github-world.js';
import {fakeGitHub} from './threads-github-world.js';

const RAISED_AT = 'a'.repeat(40);

export const FIX = 'f'.repeat(40);

export const PULL_REQUEST_DIFF = ['a/server.ts', 'src/a.ts', 'src/b.ts']
  .map(
    (file) =>
      `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -0,0 +1,50 @@\n${'+x\n'.repeat(50)}`
  )
  .join('');

export const raise = (overrides: Partial<Finding> = {}): Finding => {
  const file = overrides.file ?? 'src/a.ts';

  return finding({
    file,
    id: 'review#1',
    outcome: 'open',
    raisedAt: RAISED_AT,
    summary: 'The total skips the last row.',
    trackedFile: file,
    ...overrides,
  });
};

export type ThreadsWorld = {
  effects: FakeEffects;
  /** The calls the audit's log says failed. */
  failures: () => string[];
  github: FakeGitHub;
  /** Another run on the same pull request, with its own state. */
  nextRun: (
    state?: Partial<AuditState>,
    calls?: readonly ModelCallRecord[]
  ) => {
    /** Ends clean: the run's last answers, then those of its verdict. */
    close: (published?: Partial<AuditSummary>) => Promise<void>;
    /** Writes the run's summary, which holds `text`; a `text` that gives none is one withheld. */
    end: (
      text?: ((commentOf: CommentOf) => string | undefined) | string,
      isInterrupted?: boolean
    ) => void;
    state: AuditState;
    sync: () => Promise<void>;
  };
  /** Each thread's texts, less their marker, with whether it is resolved. */
  shown: () => {isResolved: boolean; texts: string[]}[];
};

export const threadsWorld = (): ThreadsWorld => {
  const github = fakeGitHub();
  const effects = fakeEffects({
    onRun: (call) =>
      argvOf(call).includes('--unified=3') ? ok(PULL_REQUEST_DIFF)
      : isGh(call, 'repo', 'view') ? ok('o/r\thttps://github.com/o/r\n')
      : github.answer(call),
    onRunAsync: github.answer,
  });

  return {
    effects,
    failures: () =>
      readEvents(effects.files, '/audit')
        .filter(({kind}) => kind === 'finding-threads-failed')
        .map(({call = ''}) => call),
    github,
    nextRun: (given = {}, calls = []) => {
      const state = {...emptyAuditState(), ...given};
      const threads: FindingThreads = createFindingThreads({
        auditFolder: '/audit',
        base: 'base',
        calls,
        machineryRoot: '/machinery',
        mainRoot: '/main',
        pr: 12,
        preAuditHead: RAISED_AT,
        pullRequestId: 'PR',
        root: '/tree',
        state,
      });

      return {
        close: async (published = {}) =>
          threads.answer(
            effects,
            summary({...state, reviewedHead: RAISED_AT, ...published})
          ),
        end: (text = 'the verdict', isInterrupted = false) => {
          threads.postSummary(effects, {
            isInterrupted,
            render: (commentOf) => {
              const shown = typeof text === 'string' ? text : text(commentOf);

              return {
                isWithheld: shown === undefined,
                text: `${SUMMARY_MARKER}\n${shown ?? '[withheld]'}`,
              };
            },
          });
        },
        state,
        sync: async () => threads.sync(effects),
      };
    },
    shown: () =>
      github.threads.map(({comments, isResolved}) => ({
        isResolved,
        texts: comments.map(({body}) => body.replace(/^<!-- .*? -->\n/, '')),
      })),
  };
};

/** Settles `raised` as a fix that committed `after` does. */
export const settleFixed = (
  state: AuditState,
  raised: Finding,
  after = FIX
): void => {
  raised.outcome = 'fixed';
  raised.fixCommit = after;
  state.fixes.push({
    after,
    before: RAISED_AT,
    isCommitted: true,
    label: 'round 1',
    outcome: 'committed',
    round: 1,
  });
};
