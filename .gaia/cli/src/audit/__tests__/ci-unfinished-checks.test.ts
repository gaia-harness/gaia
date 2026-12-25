import {describe, expect, test} from 'vitest';
import {requiredChecksProblem, settlePreAuditCi} from '../ci.js';
import {instantSleeps, OLD_HEAD, setup} from './ci-fixture.js';

// A check run as GitHub reports it: `app` and `status` say who runs it and how
// far it is.
const reported = (
  name: string,
  state: null | string,
  {app = 'github-actions', status = 'in_progress'} = {}
): object => ({
  app,
  id: 1,
  name,
  state,
  status: state === null ? status : 'completed',
  url: '',
});

const NOT_PASSED = 'required check build has not passed on the head yet';
const NOT_STARTED = 'required check build has no run on the head yet';
const MAY_START = 'the audit may start';
const RED = 'required check build is red';

type HeadChecks = {runs?: object[]; statuses?: object[]};

const NOTHING_RUNNING: HeadChecks = {runs: [reported('other', 'success')]};
const ACTION_RUNNING: HeadChecks = {runs: [reported('other', null)]};
const ACTION_QUEUED: HeadChecks = {
  runs: [reported('other', null, {status: 'queued'})],
};
const ACTION_AWAITS_APPROVAL: HeadChecks = {
  runs: [reported('other', null, {status: 'waiting'})],
};
const THIRD_PARTY_RUNNING: HeadChecks = {
  runs: [reported('other', null, {app: 'some-app'})],
};
const THIRD_PARTY_STATUS: HeadChecks = {
  statuses: [{id: 1, name: 'UI Tests', state: 'pending', url: ''}],
};

const MISSING = undefined;
const PENDING = reported('build', null);
const GREEN = reported('build', 'success');
const FAILED = reported('build', 'failure');

// The required check `build`, crossed with what else the head holds: the start
// check's refusal, and whether the wait before the first push waits. `setup`
// requires GAIA-Audit too, so each green row also shows that its absence never
// holds the audit.
const UNFINISHED_TABLE: readonly (readonly [
  string,
  object | undefined,
  HeadChecks,
  string,
  boolean,
])[] = [
  ['missing, nothing running', MISSING, NOTHING_RUNNING, MAY_START, false],
  ['missing, Actions running', MISSING, ACTION_RUNNING, NOT_STARTED, true],
  ['missing, Actions queued', MISSING, ACTION_QUEUED, NOT_STARTED, true],
  [
    'missing, Actions awaiting approval',
    MISSING,
    ACTION_AWAITS_APPROVAL,
    MAY_START,
    false,
  ],
  [
    'missing, third-party run running',
    MISSING,
    THIRD_PARTY_RUNNING,
    MAY_START,
    false,
  ],
  [
    'missing, third-party status pending',
    MISSING,
    THIRD_PARTY_STATUS,
    MAY_START,
    false,
  ],
  ['pending, nothing running', PENDING, NOTHING_RUNNING, NOT_PASSED, true],
  ['pending, Actions running', PENDING, ACTION_RUNNING, NOT_PASSED, true],
  [
    'pending, third-party status pending',
    PENDING,
    THIRD_PARTY_STATUS,
    NOT_PASSED,
    true,
  ],
  ['green, nothing running', GREEN, NOTHING_RUNNING, MAY_START, false],
  ['green, Actions running', GREEN, ACTION_RUNNING, MAY_START, false],
  [
    'green, third-party status pending',
    GREEN,
    THIRD_PARTY_STATUS,
    MAY_START,
    false,
  ],
  ['red, nothing running', FAILED, NOTHING_RUNNING, RED, false],
  ['red, Actions running', FAILED, ACTION_RUNNING, RED, false],
  ['red, third-party status pending', FAILED, THIRD_PARTY_STATUS, RED, false],
];

// The first read lands after the last leg ends and before GitHub lists the job
// that waits on it.
test.each([
  ['running', PENDING, NOT_PASSED],
  ['red', FAILED, RED],
  ['still missing', MISSING, MAY_START],
])(
  'a required check missing from the first read and %s on the second',
  (_name, second, refusal) => {
    const leg = reported('leg', 'failure');
    const {context} = setup({
      heads: {[OLD_HEAD]: {runs: [leg]}},
      laterRuns: {
        [OLD_HEAD]: [[leg, ...(second === undefined ? [] : [second])]],
      },
      required: ['build'],
      wait: {exitCode: 0},
    });

    expect(requiredChecksProblem(context, OLD_HEAD) ?? MAY_START).toContain(
      refusal
    );
  }
);

test('the refusal names a job that holds the audit, so a stuck one can be found', () => {
  const {context} = setup({
    heads: {[OLD_HEAD]: {runs: [GREEN, reported('stuck job', null)]}},
    required: ['build', 'missing'],
    wait: {exitCode: 0},
  });

  expect(requiredChecksProblem(context, OLD_HEAD)).toContain(
    'such as stuck job;'
  );
});

describe('a required check beside whatever else runs on the head', () => {
  test.each(UNFINISHED_TABLE)(
    '%s',
    async (_name, required, others, refusal, isWaitedFor) => {
      const options = {
        heads: {
          [OLD_HEAD]: {
            ...others,
            runs: [
              ...(required === undefined ? [] : [required]),
              ...(others.runs ?? []),
            ],
          },
        },
        laterRuns: {[OLD_HEAD]: [[GREEN, reported('other', 'success')]]},
        required: ['build'],
        wait: {exitCode: 0},
      };

      expect(
        requiredChecksProblem(setup(options).context, OLD_HEAD) ?? MAY_START
      ).toContain(refusal);

      const {context, effects} = setup(options);
      const slept = instantSleeps(effects);

      await settlePreAuditCi(context);

      expect(slept).toEqual(isWaitedFor ? [30_000] : []);
    }
  );
});
