/** A failing full test suite and a person's accept: an accept never waives the suite. */
import {expect, test} from 'vitest';
import {acceptedPark} from '../accept.js';
import {renderComment} from '../comment.js';
import type {AuditSummary} from '../comment.js';
import {acceptableStopping} from '../leftover-settle.js';
import {publishVerdict} from '../publish.js';
import {runFlow} from '../run.js';
import {emptyAuditState, SUITE_SOURCE, UNREAD_TEST_SOURCE} from '../state.js';
import type {AuditState, Finding} from '../state.js';
import {owedFile} from '../suite-owed.js';
import {argvOf, fail, ok} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {
  acceptContext,
  acceptStopping,
  finding,
  OTHER_HEAD,
  parked,
  published,
  rerunAcceptedPark,
  stoppingFile,
} from './park-accept-world.js';
import {contextFor, HEAD, isGh, summary} from './publish-world.js';
import {harness} from './run-harness.js';

const OWED_FILE = owedFile({mainRoot: '/main', pr: 12});

test('a park offers the other standing findings, never the failing suite', () => {
  const stopping = finding({id: 'review#1'});
  const standing = finding({id: 'review#2'});
  const suite = finding({
    challenger: 'stands',
    file: '',
    id: 'test-suite#1',
    source: SUITE_SOURCE,
  });

  expect(acceptableStopping([stopping], [stopping, suite, standing])).toEqual([
    stopping,
    standing,
  ]);
});

test.each([SUITE_SOURCE, UNREAD_TEST_SOURCE])(
  'a park that stopped on a %s finding never offers it',
  (source) => {
    const stopping = finding({id: 'review#1'});
    const standing = finding({id: 'review#2'});
    const unsettled = finding({
      challenger: 'stands',
      id: `${source}#1`,
      outcome: 'scope-exceeded',
      source,
    });

    expect(acceptableStopping([unsettled], [unsettled, standing])).toEqual([]);
    expect(
      acceptableStopping([unsettled, stopping], [unsettled, stopping, standing])
    ).toEqual([stopping, standing]);
  }
);

/** An accepted park whose last commit still owes a suite. */
const acceptedWithOwedSuite = (
  stoppingFindings: readonly Finding[] = parked.stoppingFindings
): FakeEffects => {
  const effects = published({...parked, stoppingFindings});

  acceptStopping(effects, HEAD, stoppingFile(effects).findings);
  effects.files.set(OWED_FILE, `${HEAD}\n`);

  return effects;
};

test('a run that a person’s accepts end still runs the owed suite first', async () => {
  const effects = acceptedWithOwedSuite();

  await rerunAcceptedPark(effects);

  expect(
    effects.runs.filter((call) => argvOf(call).includes('test:ci'))
  ).toHaveLength(1);
});

/** Makes every suite run fail until the returned function is called. */
const failSuite = (effects: FakeEffects): (() => void) => {
  const {runAsync} = effects;

  effects.runAsync = async (command, args, options) =>
    args.includes('test:ci') ? fail() : runAsync(command, args, options);

  return () => {
    effects.runAsync = runAsync;
  };
};

test('that run parks when the suite fails', async () => {
  const effects = acceptedWithOwedSuite();

  failSuite(effects);
  await expect(rerunAcceptedPark(effects)).rejects.toMatchObject({
    message: 'the full test suite fails',
    verdict: 'parked',
  });
});

/** Fails the suite of an accepted park's rerun, then publishes that park with `overrides`. */
const publishedSuiteFailure = async (
  overrides: Partial<AuditSummary> = {},
  effects = acceptedWithOwedSuite()
): Promise<FakeEffects> => {
  const passSuite = failSuite(effects);
  const state = emptyAuditState();

  await expect(rerunAcceptedPark(effects, state)).rejects.toThrow(
    'the full test suite fails'
  );
  publishVerdict(
    contextFor(effects),
    summary({
      ...state,
      reason: 'the full test suite fails',
      verdict: 'parked',
      ...overrides,
    })
  );
  passSuite();

  return effects;
};

test('the summary on a failing owed suite says it blocks the merge', () => {
  const comment = renderComment(
    summary({reason: 'the full test suite fails', verdict: 'parked'})
  );

  expect(comment).toContain('The failing test suite blocks the merge.');
});

test('the accepts outlive that park, so the next run ends on them once the suite passes', async () => {
  const effects = await publishedSuiteFailure();

  // Nobody is asked again: the park lists no finding to accept.
  expect(stoppingFile(effects).findings).toEqual([]);
  expect(acceptedPark(acceptContext(effects), HEAD)).toHaveLength(2);

  const state = await rerunAcceptedPark(effects);

  expect(state.accepted).toHaveLength(2);
  expect(
    effects.runs.filter((call) => argvOf(call).includes('test:ci'))
  ).toHaveLength(1);
});

/** What the next run holds once its brief is written, where its first review would start. */
const stateAtFirstReview = async (
  effects: FakeEffects
): Promise<AuditState> => {
  const state = emptyAuditState();

  await expect(rerunAcceptedPark(effects, state)).rejects.toThrow(
    /cannot read the review(-brief)? prompt/
  );

  return state;
};

test.each<[string, Partial<AuditSummary>]>([
  [
    'also leaves a new Major open',
    {findings: [finding({file: 'src/new.ts', summary: 'a queue drops a job'})]},
  ],
  [
    'stopped on a Minor',
    {
      stoppingFindings: [
        finding({file: 'src/new.ts', severity: 'Minor', summary: 'a typo'}),
      ],
    },
  ],
  ['ends on a head a fix moved', {head: OTHER_HEAD}],
  ['did not start on the accepts', {accepted: []}],
])(
  'a rerun that %s replaces the park, so the next run audits again',
  async (_kind, overrides) => {
    const effects = await publishedSuiteFailure(overrides);

    expect(acceptedPark(acceptContext(effects), HEAD)).toBeUndefined();
  }
);

test('a finding accepted past its scope budget stays settled in the full audit after its park is replaced', async () => {
  const accepted = finding({outcome: 'scope-exceeded'});
  const added = finding({file: 'src/new.ts', summary: 'a queue drops a job'});
  const effects = await publishedSuiteFailure(
    {findings: [added]},
    acceptedWithOwedSuite([accepted])
  );
  const {run} = effects;

  // An empty pull request description, so no distiller call runs.
  effects.run = (command, args, options) =>
    isGh({args, command}, 'pr', 'view') ?
      ok(JSON.stringify({body: '', closingIssuesReferences: []}))
    : run(command, args, options);

  const {everyAccept, headAccepts} = await stateAtFirstReview(effects);
  const next = harness({
    reviews: {
      review: [
        {...accepted, outcome: 'open'},
        {...added, id: 'review#2'},
      ],
    },
  });

  Object.assign(next.context.state, {everyAccept, headAccepts});
  const {runFix} = next.steps;
  const fixed: string[] = [];

  next.steps.runFix = async (context, label, findings, options) => {
    fixed.push(...findings.map(({summary: text}) => text));

    return runFix(context, label, findings, options);
  };

  // Resolves only when the run ends clean, so nobody is asked again.
  await runFlow(next.context, next.steps);

  expect(fixed).toEqual([added.summary]);
  expect(next.context.state.findings[0]?.outcome).toBe('scope-exceeded');
});
