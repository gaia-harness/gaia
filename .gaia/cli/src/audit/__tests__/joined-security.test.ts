/** An entry joined from two findings on one line never hides, drops or publishes the security finding it holds. */
import {describe, expect, test} from 'vitest';
import {runStagesAfterAcceptedPark} from '../accepted-park-stages.js';
import {renderComment} from '../comment.js';
import {joinSameLine} from '../join-findings.js';
import type {PreexistingProof} from '../preexisting-check.js';
import {markRunSecurity, runSecuritySet} from '../run-security.js';
import {runFlow} from '../run.js';
import {writeSecurityRecord} from '../security-record.js';
import type {Finding} from '../state.js';
import {rerun} from './accepted-park-world.js';
import {summary as commentSummary} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {finding, flowContext, newWorld, worldEffects} from './fix-world.js';
import {harness} from './run-harness.js';

const HEAD = 'a'.repeat(40);
const FLAGGED = {isFlaggedSecurity: true, isSecurity: true} as const;

// Its `Fix:` sentence is the first of the joined summary, so all that follows it
// could be read as the fix.
const FIRST = 'Reads a null id. Fix: check it.';
const SECOND = 'the token is public';

const first = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    id: 'review#1',
    line: 12,
    raisedAt: HEAD,
    severity: 'Minor',
    source: 'review',
    summary: FIRST,
    ...overrides,
  });

const second = (overrides: Partial<Finding> = {}): Finding =>
  first({
    ...FLAGGED,
    id: 'pr-review#1',
    source: 'pr-review',
    summary: SECOND,
    ...overrides,
  });

const joined = (overrides: Partial<Finding> = {}): Finding => {
  const context = flowContext(fakeEffects(), async () => {
    throw new Error('no call');
  });
  const found = [first(FLAGGED), second()];

  context.state.findings.push(...found);
  joinSameLine(context, found);

  const [entry, ...rest] = context.state.findings;

  if (entry === undefined || rest.length > 0) throw new Error('not joined');

  return {...entry, ...overrides};
};

/** The summaries the local record holds after a rerun on accepts. */
const recordAfterRerun = (earlier: Finding[], later: Finding[]): string[] => {
  const effects = worldEffects(newWorld());
  const context = {effects, mainRoot: '/main', pr: 12};

  writeSecurityRecord(context, 'head-1', earlier);

  const file = writeSecurityRecord(
    {...context, isAdded: true},
    'head-2',
    later
  );
  const record = JSON.parse(effects.readFile(file ?? '') ?? '') as {
    findings: Finding[];
  };

  return record.findings.map(({summary}) => summary);
};

const FIXED = {outcome: 'fixed'} as const;

describe('the local record after a rerun on accepts', () => {
  test.each<[string, Finding[], Finding[], string[]]>([
    [
      'keeps a joined entry when only its first finding is fixed',
      [joined()],
      [first({...FLAGGED, ...FIXED})],
      [joined().summary],
    ],
    [
      'keeps a joined entry when only its second finding is fixed',
      [joined()],
      [second(FIXED)],
      [joined().summary],
    ],
    [
      'keeps a joined entry beside a finding that takes its id',
      [joined()],
      [first(FLAGGED)],
      [joined().summary, FIRST],
    ],
    [
      'keeps a finding on the line whose problem the fixed entry does not state',
      [first({...FLAGGED, summary: 'leaks the key'})],
      [joined(FIXED)],
      ['leaks the key'],
    ],
    [
      'drops a joined entry once the same joined entry is fixed',
      [joined()],
      [joined(FIXED)],
      [],
    ],
  ])('%s', (_name, earlier, later, expected) => {
    expect(recordAfterRerun(earlier, later)).toEqual(expected);
  });
});

test.each([
  ['its first finding is', first({...FLAGGED, id: 'pr-review#1'}), 1],
  ['the whole entry is', joined({id: 'pr-review#1'}), undefined],
])(
  'a joined entry a park withheld is counted until it is raised again whole: %s',
  async (_name, raised, expected) => {
    const {context} = await rerun([], {
      prReview: [{...raised, outcome: 'recorded'}],
      runStages: runStagesAfterAcceptedPark,
      securityRecord: [joined()],
      withheldDeferred: 1,
    });

    expect(context.state.withheldDeferred).toBe(expected);
  }
);

test.each([
  ['the first', 'Reads a null id.'],
  ['the second', SECOND],
])(
  'the public comment withholds a finding elsewhere that repeats %s problem of a joined security entry',
  (_name, words) => {
    const repeat = finding({
      file: 'src/other.ts',
      id: 'fix-review#1',
      isFlaggedSecurity: false,
      isSecurity: false,
      outcome: 'recorded',
      severity: 'Minor',
      summary: words,
    });
    const findings = [joined({outcome: 'recorded'}), repeat];

    markRunSecurity(findings, runSecuritySet(findings));

    expect(repeat.isSecurity).toBe(true);
    expect(renderComment(commentSummary({findings}))).not.toContain(words);
  }
);

test('a joined entry stays withheld when only one of its findings repeats a security finding', () => {
  const entry = joined({
    isFlaggedSecurity: false,
    isSecurityByWords: true,
    outcome: 'recorded',
  });
  const findings = [second({file: 'src/other.ts', ...FIXED}), entry];

  markRunSecurity(findings, runSecuritySet(findings));

  expect(entry.isSecurity).toBe(true);
  expect(renderComment(commentSummary({findings}))).not.toContain(SECOND);
});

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

// A default audit that escalated can have recorded the first one.
test('a recorded finding raised again beside another on its line leaves that one its own entry', async () => {
  // Both are proven to cite one place only when each names its tracked file and
  // the commit has the line.
  const tracked = {trackedFile: first().file};
  const {context, steps} = harness({
    prReview: [
      first({
        ...tracked,
        id: 'pr-review#1',
        source: 'pr-review',
        summary: 'counts one too many',
      }),
    ],
    reviews: {review: [second({...tracked, id: 'review#1', source: 'review'})]},
  });

  const {effects, state} = context;
  const unanswered = effects.run;

  effects.run = (command, args, options) =>
    args.includes('cat-file') ?
      ok('a line\n'.repeat(20))
    : unanswered(command, args, options);
  state.findings.push(
    second({
      ...tracked,
      id: 'default#1',
      outcome: 'recorded',
      preexisting: PROOF,
      severity: 'Major',
      source: 'default',
    })
  );
  await runFlow(context, steps);

  expect(state.findings.map(({id, isJoined}) => ({id, isJoined}))).toEqual([
    {id: 'default#1', isJoined: undefined},
    {id: 'pr-review#1', isJoined: undefined},
  ]);
});
