/** A HEAD that is not where the run left it, on a real repository. */
import {afterEach, beforeEach, expect, test} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runFix} from '../fix.js';
import {publishVerdict} from '../publish.js';
import type {Stop} from '../run-stop.js';
import {EXIT, withMovedHead} from '../run-stop.js';
import type {AuditSession} from '../session.js';
import {argvOf, fail, fakeEffects} from './fake-effects.js';
import {finding, scriptedCalls} from './fix-world.js';
import {git, setup, write} from './gate-manifest-repo.js';
import {contextFor, FOLDER, githubAt, HEAD, summary} from './publish-world.js';

const CLEAN: Stop = {
  exitCode: EXIT.clean,
  reason: '',
  stopping: [],
  verdict: 'clean',
};

let root = '';
let scratch = '';
let left = '';
let session: AuditSession;

const headNow = (): string => git(root, 'rev-parse', 'HEAD').trim();

const commit = (...args: string[]): void => {
  write(root, 'app/a.ts', `export const at = ${Date.now()};\n`);
  git(root, 'commit', '-q', '--no-verify', '-am', 'by hand', ...args);
};

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'head-check-'));

  const {context} = setup(scratch);

  ({root} = context);
  git(root, 'branch', 'other');
  commit();
  left = headNow();
  session = {
    effects: context.effects,
    isInterrupted: false,
    options: {root},
    preflight: {
      auditFolder: context.auditFolder,
      branch: 'main',
      preAuditHead: left,
    },
    state: context.state,
  } as AuditSession;
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

const settle = (stop: Stop = CLEAN): Stop => withMovedHead(session, stop);

test.each<[string, () => void]>([
  [
    'a new commit',
    () => {
      commit();
    },
  ],
  [
    'a reset to an older commit',
    () => {
      git(root, 'reset', '-q', '--hard', 'HEAD~1');
    },
  ],
  [
    'an amended commit',
    () => {
      commit('--amend');
    },
  ],
  [
    'a checkout of another branch',
    () => {
      git(root, 'checkout', '-q', 'other');
    },
  ],
  [
    'a checkout of another branch at the same commit',
    () => {
      git(root, 'checkout', '-q', '-b', 'copy');
    },
  ],
  [
    'a detached HEAD',
    () => {
      git(root, 'checkout', '-q', '--detach');
    },
  ],
])(
  'parks a clean run after %s, names both places and moves nothing back',
  (_name, move) => {
    Object.assign(session.state, {
      isEveryStageRun: true,
      prReviewedHead: left,
      reviewedHead: left,
    });
    move();

    const moved = headNow();
    const stop = settle();

    expect(stop).toMatchObject({
      exitCode: EXIT.parked,
      isUnfinishedOnly: false,
      verdict: 'parked',
    });
    expect(stop.reason).toContain(`from ${left.slice(0, 9)}`);
    expect(stop.reason).toContain(`to ${moved.slice(0, 9)}`);
    expect(stop.reason).not.toMatch(
      /\b(?:call|copy|drop|other|reset|revert)\b/
    );
    expect(headNow()).toBe(moved);
    // No later run may narrow from this one, or skip stages on its accepts.
    expect(session.state).toMatchObject({
      isEveryStageRun: false,
      prReviewedHead: undefined,
      reviewedHead: undefined,
    });
  }
);

test('keeps the verdict and reason of a run whose HEAD is where its last fix left it', () => {
  commit();
  session.state.fixes.push({
    after: headNow(),
    before: left,
    isCommitted: true,
    label: 'review',
    outcome: 'committed',
    round: 1,
  });

  expect(settle()).toBe(CLEAN);
});

test('says why the run stopped before where HEAD is, and judges no run a signal ended', () => {
  commit();

  const parked: Stop = {...CLEAN, reason: 'a fix ended', verdict: 'parked'};

  expect(settle(parked).reason).toMatch(/^a fix ended; HEAD moved/);

  session.isInterrupted = true;

  expect(settle(parked)).toBe(parked);
});

test('no later fix starts on a commit somebody made between two fixes', async () => {
  const {context} = setup(scratch, {rootName: 'second'});
  const {call, specs} = scriptedCalls([]);

  context.branch = 'main';
  context.call = call;
  context.preAuditHead = left;

  await expect(
    runFix(context, 'round-1', [finding({file: 'app/a.ts'})])
  ).rejects.toMatchObject({
    message: 'no further fix could start',
    verdict: 'parked',
  });
  expect(specs).toHaveLength(0);
});

const PARK_SCRIPT = '/machinery/.gaia/scripts/autonomy-park.sh';

// Publishes an unattended park of a run whose HEAD moved, by a park script of `text`.
const publishMoved = (text: string, {isBranchGone = false} = {}) => {
  const github = githubAt(HEAD);
  const effects = fakeEffects({
    onRun: (run) =>
      isBranchGone && argvOf(run).includes('refs/heads/feat/x') ?
        fail('')
      : github(run),
  });

  effects.files.set(PARK_SCRIPT, text);
  publishVerdict(
    contextFor(effects),
    summary({
      isUnattended: true,
      movedHeadNote: 'HEAD moved during the audit',
      reason: 'it stopped; HEAD moved during the audit',
      stoppingFindings: [finding()],
      unpushedBranch: 'feat/x',
      verdict: 'parked',
    })
  );

  return {
    comment: effects.files.get(`${FOLDER}/pr-comment.md`),
    events: effects.files.get(`${FOLDER}/events.jsonl`),
    parkArguments: effects.runs
      .map((run) => argvOf(run))
      .find((argv) => argv[0] === 'bash' && argv[1] === PARK_SCRIPT),
  };
};

test('the park of a moved HEAD names the branch it must not push, and the comment says HEAD moved beside its findings', () => {
  const {comment, parkArguments} = publishMoved(
    '--no-comment --unpushed-branch'
  );

  expect(parkArguments?.join(' ')).toContain('--unpushed-branch feat/x');
  expect(comment).toContain('HEAD moved during the audit.');
});

test.each<[string, Parameters<typeof publishMoved>]>([
  ['would push a moved HEAD', ['--no-comment']],
  [
    'cannot find the branch, renamed meanwhile,',
    ['--unpushed-branch', {isBranchGone: true}],
  ],
])('a park script that %s is not called', (_name, given) => {
  const {comment, events, parkArguments} = publishMoved(...given);

  expect(parkArguments).toBeUndefined();
  expect(comment).toContain('HEAD moved during the audit.');
  expect(events).toContain('"kind":"park-skipped"');
});
