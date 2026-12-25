import {describe, expect, test, vi} from 'vitest';
import {renderComment} from '../comment.js';
import {JOINED_NOTICE, joinSameLine} from '../join-findings.js';
import type {PreexistingProof} from '../preexisting-check.js';
import {provePreexisting} from '../preexisting-check.js';
import {recordPreexisting} from '../preexisting-settle.js';
import {runFlow} from '../run.js';
import type {Finding, FlowContext} from '../state.js';
import {summary as commentSummary} from './comment-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext, newWorld, worldEffects} from './fix-world.js';
import {harness, MAJOR, MINOR} from './run-harness.js';

vi.mock(import('../preexisting-check.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  provePreexisting: vi.fn<typeof provePreexisting>(),
}));

const prove = vi.mocked(provePreexisting);

const HEAD = 'a'.repeat(40);

const PROOF: PreexistingProof = {
  base: 'base',
  edits: [],
  head: HEAD,
  method: '',
  results: {
    base: 'present',
    edited: 'absent',
    empty: 'absent',
    head: 'present',
  },
  script: '',
};

const first = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    failureScenario: 'a null id crashes',
    id: 'review#1',
    line: 12,
    raisedAt: HEAD,
    source: 'review',
    summary: 'reads a null id',
    ...overrides,
  });

const second = (overrides: Partial<Finding> = {}): Finding =>
  first({
    failureScenario: 'the total is off by one',
    id: 'pr-review#1',
    source: 'pr-review',
    summary: 'counts one too many',
    ...overrides,
  });

const join = (found: Finding[]): FlowContext => {
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no call');
  });

  context.state.findings.push(...found);
  joinSameLine(context, found);

  return context;
};

describe('joinSameLine', () => {
  test('two reviews of one line become one entry with both texts and the higher severity', () => {
    const {state} = join([
      first({severity: 'Minor'}),
      second({challenger: 'stands', severity: 'Major'}),
    ]);

    expect(state.findings).toHaveLength(1);
    expect(state.findings[0]).toMatchObject({
      challenger: 'stands',
      id: 'review#1',
      severity: 'Major',
    });
    const {failureScenario, summary: title} = state.findings[0]!;

    expect(failureScenario.startsWith(JOINED_NOTICE)).toBe(true);

    for (const text of ['a null id crashes', 'the total is off by one']) {
      expect(failureScenario).toContain(text);
    }

    for (const text of ['reads a null id', 'counts one too many']) {
      expect(title).toContain(text);
      expect(failureScenario).toContain(text);
    }
  });

  test.each<[string, Partial<Finding>]>([
    ['on another line', {line: 13}],
    ['with no line', {line: undefined}],
    ['in another file', {file: 'src/b.ts'}],
    ['already refuted', {outcome: 'refuted'}],
    ['raised on another head', {raisedAt: 'b'.repeat(40)}],
    ['holding a requirement conflict', {challenger: 'requirement-conflict'}],
    ['from the same review', {source: 'review'}],
  ])('a finding %s keeps its own entry', (_name, overrides) => {
    expect(join([first(), second(overrides)]).state.findings).toHaveLength(2);
  });

  // A review can give 0 when it has no line.
  test.each([undefined, 0])(
    'two findings that both name no line (%s) keep their entries',
    (line) => {
      expect(join([first({line}), second({line})]).state.findings).toHaveLength(
        2
      );
    }
  );

  test('a security mark on either one covers the entry', () => {
    const {state} = join([
      first(),
      second({isFlaggedSecurity: true, isSecurity: true, severity: 'Minor'}),
    ]);

    expect(state.findings).toMatchObject([
      {isFlaggedSecurity: true, isSecurity: true},
    ]);
    expect(state.findings[0]?.isSecurityByWords).not.toBe(true);
  });
});

test('the public comment only counts an entry one of whose two texts is a security finding', () => {
  const {state} = join([
    first(),
    second({
      failureScenario: 'any visitor reads the token',
      isFlaggedSecurity: true,
      isSecurity: true,
      severity: 'Minor',
      summary: 'the token is public',
    }),
  ]);
  const comment = renderComment(
    commentSummary({findings: state.findings, verdict: 'parked'})
  );

  expect(comment).toContain('Diverted security findings: 1');

  for (const text of [
    'any visitor reads the token',
    'the token is public',
    'reads a null id',
    'a null id crashes',
  ]) {
    expect(comment).not.toContain(text);
  }
});

test('of two defects on one line, the one left standing is still fixed when the other is refuted', async () => {
  const run = harness({
    prReview: [{...MAJOR, raisedAt: HEAD, summary: 'counts one too many'}],
    reviews: {review: [{...MAJOR, raisedAt: HEAD, summary: 'reads a null'}]},
  });
  const fixed: string[] = [];
  const {runFix} = run.steps;

  run.steps.challengeFindings = async (_context, findings) => {
    for (const entry of findings) {
      if (entry.id === 'review#1') entry.outcome = 'refuted';
    }
  };

  run.steps.runFix = async (context, label, findings) => {
    fixed.push(...findings.map(({summary}) => summary));

    return runFix(context, label, findings);
  };
  await runFlow(run.context, run.steps);

  expect(fixed).toEqual(['counts one too many']);
});

/** Which findings were checked, and which the park still holds, when the check proves only `proven`. */
const parkOf = async (found: Finding[], proven: readonly string[]) => {
  const {state} = join(found);
  const context = flowContext(worldEffects(newWorld()), async () => {
    throw new Error('no call');
  });
  const checked: string[] = [];

  prove.mockImplementation(async (_context, {id}) => {
    checked.push(id);

    return proven.includes(id) ? PROOF : undefined;
  });

  const parking = await recordPreexisting(context, state.findings);

  return {checked, parking: parking.map(({id}) => id)};
};

describe('a security finding on the line of another', () => {
  const security = {isFlaggedSecurity: true, isSecurity: true} as const;

  test.each<[string, string[], string[]]>([
    ['both proven', ['review#1', 'pr-review#1'], []],
    ['one proven', ['review#1'], ['pr-review#1']],
  ])(
    'a Critical or Major that each review flags security keeps its own entry, and each is checked: %s',
    async (_name, proven, parking) => {
      const found = [
        first({...security, severity: 'Major'}),
        second({...security, severity: 'Critical'}),
      ];

      await expect(parkOf(found, proven)).resolves.toEqual({
        checked: ['review#1', 'pr-review#1'],
        parking,
      });
    }
  );

  test('a flagged Minor joined with a plain Major parks with no check', async () => {
    const found = [
      first({severity: 'Major'}),
      second({...security, severity: 'Minor'}),
    ];

    await expect(parkOf(found, ['review#1'])).resolves.toEqual({
      checked: [],
      parking: ['review#1'],
    });
    expect(found[0]).toMatchObject({
      isFlaggedSecurity: true,
      isJoined: true,
      severity: 'Major',
    });
  });
});

test('one defect both reviews raise is fixed as one entry', async () => {
  const run = harness({
    prReview: [{...MINOR, raisedAt: HEAD}],
    reviews: {review: [{...MAJOR, raisedAt: HEAD}]},
  });

  await runFlow(run.context, run.steps);

  expect(
    run.context.state.findings.map(({id, outcome}) => [id, outcome])
  ).toEqual([['review#1', 'fixed']]);
});
