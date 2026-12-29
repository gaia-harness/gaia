import {describe, expect, test} from 'vitest';
import {readStartChecks} from '../ci-start.js';
import {OLD_HEAD, setup} from './ci-fixture.js';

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
const NEEDS_A_START =
  'required check build has no run on the head; start one there';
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
const ACTION_ENDED_UNMARKED: HeadChecks = {
  runs: [{...reported('other', 'success'), status: 'in_progress'}],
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

// The required check `build`, crossed with what else the head holds: what a
// run that waits for no CI of its own is refused with. `setup` requires
// GAIA-Audit too, so each green row also shows that its absence never holds
// the audit.
const UNFINISHED_TABLE: readonly (readonly [
  string,
  object | undefined,
  HeadChecks,
  string,
])[] = [
  ['missing, nothing running', MISSING, NOTHING_RUNNING, NEEDS_A_START],
  ['missing, Actions running', MISSING, ACTION_RUNNING, NOT_STARTED],
  ['missing, Actions queued', MISSING, ACTION_QUEUED, NOT_STARTED],
  [
    'missing, Actions awaiting approval',
    MISSING,
    ACTION_AWAITS_APPROVAL,
    NEEDS_A_START,
  ],
  [
    'missing, Actions ended but never marked completed',
    MISSING,
    ACTION_ENDED_UNMARKED,
    NEEDS_A_START,
  ],
  [
    'missing, third-party run running',
    MISSING,
    THIRD_PARTY_RUNNING,
    NEEDS_A_START,
  ],
  [
    'missing, third-party status pending',
    MISSING,
    THIRD_PARTY_STATUS,
    NEEDS_A_START,
  ],
  ['pending, nothing running', PENDING, NOTHING_RUNNING, NOT_PASSED],
  ['pending, Actions running', PENDING, ACTION_RUNNING, NOT_PASSED],
  [
    'pending, third-party status pending',
    PENDING,
    THIRD_PARTY_STATUS,
    NOT_PASSED,
  ],
  ['green, nothing running', GREEN, NOTHING_RUNNING, MAY_START],
  ['green, Actions running', GREEN, ACTION_RUNNING, MAY_START],
  ['green, third-party status pending', GREEN, THIRD_PARTY_STATUS, MAY_START],
  [
    'green, a second run of it unfinished',
    GREEN,
    {runs: [PENDING]},
    NOT_PASSED,
  ],
  ['red, nothing running', FAILED, NOTHING_RUNNING, RED],
  ['red, Actions running', FAILED, ACTION_RUNNING, RED],
  ['red, third-party status pending', FAILED, THIRD_PARTY_STATUS, RED],
];

// The first read lands after the last leg ends and before GitHub lists the job
// that waits on it.
test.each([
  ['running', PENDING, NOT_PASSED],
  ['red', FAILED, RED],
  ['still missing', MISSING, NEEDS_A_START],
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

    expect(
      readStartChecks(context, OLD_HEAD, {isEveryRowRequired: true}).problem
    ).toContain(refusal);
  }
);

test('the refusal names a job that holds the audit, so a stuck one can be found', () => {
  const {context} = setup({
    heads: {[OLD_HEAD]: {runs: [GREEN, reported('stuck job', null)]}},
    required: ['build', 'missing'],
    wait: {exitCode: 0},
  });

  expect(
    readStartChecks(context, OLD_HEAD, {isEveryRowRequired: true}).problem
  ).toContain('such as stuck job;');
});

test('the refusal gives the command for a check GitHub left unfinished after its run ended', () => {
  const {context} = setup({
    heads: {
      [OLD_HEAD]: {
        runs: [
          {
            ...GREEN,
            status: 'in_progress',
            url: 'https://github.com/o/r/actions/runs/99/job/5',
          },
        ],
      },
    },
    jobs: '1 completed',
    required: ['build'],
    wait: {exitCode: 0},
  });

  expect(
    readStartChecks(context, OLD_HEAD, {isEveryRowRequired: true}).problem
  ).toContain('gh run rerun --job 5');
});

describe('a required check beside whatever else runs on the head', () => {
  test.each(UNFINISHED_TABLE)('%s', (_name, required, others, refusal) => {
    const {context} = setup({
      heads: {
        [OLD_HEAD]: {
          ...others,
          runs: [
            ...(required === undefined ? [] : [required]),
            ...(others.runs ?? []),
          ],
        },
      },
      required: ['build'],
      wait: {exitCode: 0},
    });

    // An audit that reads CI itself starts whatever the checks say.
    expect(readStartChecks(context, OLD_HEAD).problem).toBeUndefined();
    expect(
      readStartChecks(context, OLD_HEAD, {isEveryRowRequired: true}).problem ??
        MAY_START
    ).toContain(refusal);
  });
});
