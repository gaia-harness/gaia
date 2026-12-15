import {describe, expect, test} from 'vitest';
import {challengeFindings} from '../challenge.js';
import type {AuditSummary} from '../comment.js';
import {TIMED_OUT_EXIT} from '../effects.js';
import {judgeFinding, settleConflicts} from '../judge.js';
import {acceptableStopping, settleLeftovers} from '../leftover-settle.js';
import {publishVerdict} from '../publish.js';
import {citedPath} from '../repo-relative.js';
import {addFindings} from '../review.js';
import {comparableFile, publicRunText} from '../run-security.js';
import {isUnfixedSecurity} from '../security-record.js';
import type {Finding, FlowContext, ModelCallRecord} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {
  newWorld,
  scriptedCalls,
  flowContext as worldContext,
  worldEffects,
} from './fix-world.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

const RECORDS = '/main/.gaia/local/protected/audit';
const SEEN = `${RECORDS}/security-seen-12`;

// Two files whose paths share everything up to a space or a route group's `(`.
const PREFIX_SHARING_PAIRS = [
  ['wiki/concepts/GitHub Labels.md', 'wiki/concepts/GitHub Actions.md'],
  ['app/routes/($lang)._index.tsx', 'app/routes/(auth).login.tsx'],
];

const flowContext = (): FlowContext & {effects: FakeEffects} => {
  const effects = fakeEffects({onRun: () => ok(`${HEAD}\n`)});

  return {
    auditFolder: FOLDER,
    base: 'b'.repeat(40),
    briefFile: `${FOLDER}/brief.md`,
    call: async () => {
      throw new Error('no model call');
    },
    effects,
    hasRequirements: false,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: '/machinery',
    mainRoot: '/main',
    pr: 12,
    preAuditHead: HEAD,
    root: '/tree',
    runFolder: '/main/.gaia/local/runs/feat/x',
    state: emptyAuditState(),
    temporaryRoot: '/tmp-root',
  };
};

// Every source a stage adds findings under: the code review, a fix review,
// the PR review, CI, the final gate, the prose check and a held-out security
// test.
const STAGES = [
  'review',
  'first-review',
  'fix-review-1',
  'pr-review',
  'ci',
  'final-gate',
  'prose-check',
  'security-test-1',
];

describe('a finding in a file holding this run security finding is security', () => {
  test.each(STAGES)(
    'the %s stage marks it whatever the reviewer flag said',
    (stage) => {
      const context = flowContext();

      addFindings(context, 'review', [
        {file: 'src/a.ts', security: true, summary: 'first'},
      ]);

      const [added] = addFindings(context, stage, [
        {file: 'src/a.ts', summary: 'the same issue, reported again'},
      ]);

      expect(added?.isSecurity).toBe(true);
    }
  );

  test('a finding in another file keeps its own flag', () => {
    const context = flowContext();

    addFindings(context, 'review', [
      {file: 'src/a.ts', security: true, summary: 'first'},
    ]);

    const [added] = addFindings(context, 'pr-review', [
      {file: 'src/b.ts', summary: 'unrelated'},
    ]);

    expect(added?.isSecurity).toBe(false);
  });

  test('a refuted security finding marks nothing', () => {
    const context = flowContext();

    addFindings(context, 'review', [
      {file: 'src/a.ts', security: true, summary: 'first'},
    ]);

    for (const raised of context.state.findings) raised.outcome = 'refuted';

    const [added] = addFindings(context, 'pr-review', [
      {file: 'src/a.ts', summary: 'again'},
    ]);

    expect(added?.isSecurity).toBe(false);
  });

  test('a security finding that names no file makes every finding security', () => {
    const context = flowContext();

    addFindings(context, 'review', [{security: true, summary: 'no file'}]);

    const [added] = addFindings(context, 'ci', [
      {file: 'src/z.ts', summary: 'anything'},
    ]);

    expect(added?.isSecurity).toBe(true);
  });

  test.each(['./src/a.ts', 'src//a.ts', 'src/a.ts:12', 'src/a.ts:12-20'])(
    'the same file spelled %s is covered',
    (file) => {
      const context = flowContext();

      addFindings(context, 'review', [
        {file: 'src/a.ts', security: true, summary: 'first'},
      ]);

      const [added] = addFindings(context, 'pr-review', [
        {file, summary: 'again'},
      ]);

      expect(added?.isSecurity).toBe(true);
    }
  );

  test('two findings of one answer that share a file agree', () => {
    const context = flowContext();
    const added = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'plain'},
      {file: 'src/a.ts', security: true, summary: 'flagged'},
    ]);

    expect(added.map((finding) => finding.isSecurity)).toEqual([true, true]);
  });
});

// A tracked name that only matching git's listing reads the same from its
// quoted spelling and its bare one: with no listing, the bare one is cut short
// after `.js`, as is the one led by a word.
const SPACED_FILE = 'notes/Next.js setup.sh';

type Listing = 'fails' | 'holds the file' | 'lacks the file';

const listingContext = (
  current: () => {failing: string; head: string; listing: Listing}
): FlowContext => {
  const effects = fakeEffects({
    onRun: ({args}) => {
      const verb = ['ls-files', 'diff'].find((name) => args.includes(name));

      const {failing, head, listing} = current();

      if (verb === undefined) return ok(`${head}\n`);

      if (listing === 'fails' && verb === failing) return fail();

      // A later add reads only the branch diff, so that is what drops the file.
      if (verb === 'diff') {
        return ok(listing === 'lacks the file' ? 'src/other.ts\0' : '');
      }

      return ok(listing === 'holds the file' ? `${SPACED_FILE}\0` : '');
    },
  });

  return {...flowContext(), effects};
};

describe('a security finding file stays security as git listings change', () => {
  test.each<[string, string, Listing, Listing]>([
    [
      'the file leaves the listing',
      'ls-files',
      'holds the file',
      'lacks the file',
    ],
    ['the diff fails on a later add', 'diff', 'holds the file', 'fails'],
    ['ls-files fails on the first add', 'ls-files', 'fails', 'holds the file'],
    ['the diff fails on the first add', 'diff', 'fails', 'holds the file'],
  ])('when %s', (_name, failing, first, later) => {
    let head = HEAD;
    let listing = first;
    const context = listingContext(() => ({failing, head, listing}));
    const flagged = addFindings(context, 'review', [
      {file: SPACED_FILE, security: true, summary: 'flagged'},
    ]);

    head = 'e'.repeat(40);
    listing = later;
    // The quoted one needs the flagged finding matched to the tracked file; the
    // one led by a word needs its own match, from the files listed before.
    const added = addFindings(context, 'fix-review-1', [
      {file: `"${SPACED_FILE}"`, summary: 'the same issue, reported again'},
      {file: `see ${SPACED_FILE}`, summary: 'and once more'},
    ]);
    const findings = [...flagged, ...added];

    expect(findings.map((finding) => finding.isSecurity)).toEqual([
      true,
      true,
      true,
    ]);

    const published = publicRunText(
      [],
      added.map(({id}) => ({label: `judge ${id}`}) as ModelCallRecord),
      context.state.findings
    );

    expect(published.calls.map(({label}) => label)).toEqual([
      'judge a security finding',
      'judge a security finding',
    ]);
  });
});

const github = (call: RunCall): ReturnType<typeof ok> | undefined => {
  if (isGh(call, 'repo', 'view')) return ok('o/r\n');

  if (isGh(call, 'pr', 'view')) return ok(`${HEAD}\n`);

  return undefined;
};

// A listing that answers, hangs until its deadline, or fails outright.
type ListingAnswer = 'fails' | 'succeeds' | 'times out';

const UNRELATED_REASONING = 'the unrelated finding reasoning';

const timedListingContext = (
  current: () => {head?: string; listing: ListingAnswer; verb: string}
): FlowContext => {
  const effects = fakeEffects({
    onRun: ({args}) => {
      const verb = ['ls-files', 'diff'].find((name) => args.includes(name));

      const answer = current();

      if (verb === undefined) return ok(`${answer.head ?? HEAD}\n`);

      if (verb === answer.verb && answer.listing === 'times out') {
        return fail('timed out', TIMED_OUT_EXIT);
      }

      if (verb === answer.verb && answer.listing === 'fails') return fail();

      return ok(verb === 'ls-files' ? `${SPACED_FILE}\0src/b.ts\0` : '');
    },
  });

  return {...flowContext(), effects};
};

// What the run would publish about each finding: its ruling and its step label.
const publishedAbout = (context: FlowContext) =>
  publicRunText(
    context.state.findings.map(({id}) => ({
      findingId: id,
      securityText: 'a security finding was ruled on',
      text: `${id}: ${UNRELATED_REASONING}`,
    })),
    context.state.findings.map(
      ({id}) => ({label: `judge ${id}`}) as ModelCallRecord
    ),
    context.state.findings
  );

const expectEveryFindingWithheld = (context: FlowContext): void => {
  const runText = publishedAbout(context);
  const text = [
    ...runText.rulings,
    ...runText.calls.map(({label}) => label),
  ].join('\n');

  expect(text).not.toContain(UNRELATED_REASONING);

  for (const {id} of context.state.findings) expect(text).not.toContain(id);

  // The posted comment, for a park that stopped on every finding.
  const effects = fakeEffects({onRun: github});

  publishVerdict(
    contextFor(effects),
    summary({
      findings: context.state.findings,
      reason: 'a park',
      stoppingFindings: acceptableStopping(
        context.state.findings,
        context.state.findings
      ),
      verdict: 'parked',
    })
  );
  const comment = effects.files.get(`${FOLDER}/pr-comment.md`);
  const record = effects.files.get(`${RECORDS}/security-12.json`);

  expect(comment).toContain('Diverted security findings');

  for (const {file, id, summary: detail} of context.state.findings) {
    expect(record).toContain(detail);
    expect(comment).not.toContain(detail);
    expect(comment).not.toContain(id);
    expect(comment).not.toContain(file);
  }

  // The comment writes a space in a path as `-`.
  expect(comment).not.toContain('Next.js');
  expect(comment).not.toContain('src/b.ts');

  expect(context.state.findings.map((finding) => finding.isSecurity)).toEqual(
    context.state.findings.map(() => true)
  );
};

describe('a tracked-file listing that times out or fails while findings are added', () => {
  const security = {
    file: SPACED_FILE,
    security: true,
    summary: 'the flagged report',
  };
  const unrelated = {file: 'src/b.ts', summary: 'the unrelated report'};

  test.each<ListingAnswer>(['times out', 'fails'])(
    'withholds every finding when the diff %s at a head after the security finding',
    (answer) => {
      let head = HEAD;
      let listing: ListingAnswer = 'succeeds';
      const context = timedListingContext(() => ({
        head,
        listing,
        verb: 'diff',
      }));

      addFindings(context, 'review', [security]);
      head = 'e'.repeat(40);
      listing = answer;
      addFindings(context, 'fix-review-1', [unrelated]);

      expectEveryFindingWithheld(context);
    }
  );

  test.each(['ls-files', 'diff'])(
    'withholds every finding when %s fails outright on the first add',
    (verb) => {
      const context = timedListingContext(() => ({listing: 'fails', verb}));

      addFindings(context, 'review', [
        security,
        {file: `"${SPACED_FILE}"`, summary: 'the same issue, reported again'},
        unrelated,
      ]);

      expectEveryFindingWithheld(context);
    }
  );

  test.each(['ls-files', 'diff'])(
    'withholds every finding when %s times out on the add holding the security finding',
    (verb) => {
      const context = timedListingContext(() => ({
        listing: 'times out',
        verb,
      }));

      addFindings(context, 'review', [security, unrelated]);

      expectEveryFindingWithheld(context);
    }
  );

  test.each(['ls-files', 'diff'])(
    'keeps withholding when %s times out and then fails as the security finding arrives',
    (verb) => {
      let listing: ListingAnswer = 'times out';
      const context = timedListingContext(() => ({listing, verb}));

      addFindings(context, 'review', [unrelated]);
      listing = 'fails';
      addFindings(context, 'fix-review-1', [security]);

      expectEveryFindingWithheld(context);
    }
  );

  test('withholds nothing for a refuted security finding', () => {
    let head = HEAD;
    let listing: ListingAnswer = 'succeeds';
    const context = timedListingContext(() => ({head, listing, verb: 'diff'}));

    addFindings(context, 'review', [security]);

    for (const raised of context.state.findings) raised.outcome = 'refuted';

    head = 'e'.repeat(40);
    listing = 'times out';
    const [added] = addFindings(context, 'fix-review-1', [unrelated]);

    expect(added?.isUnlisted).toBe(true);
    expect(added?.isSecurity).toBe(false);
  });

  test.each<{
    answer: ListingAnswer;
    securityArrives: 'after the failed add' | 'before the failed add';
  }>([
    {answer: 'times out', securityArrives: 'before the failed add'},
    {answer: 'fails', securityArrives: 'before the failed add'},
    {answer: 'times out', securityArrives: 'after the failed add'},
    {answer: 'fails', securityArrives: 'after the failed add'},
  ])(
    'counts a listing that $answer on an add made only of re-reports, security finding $securityArrives',
    ({answer, securityArrives}) => {
      let head = HEAD;
      let listing: ListingAnswer = 'succeeds';
      const context = timedListingContext(() => ({
        head,
        listing,
        verb: 'diff',
      }));
      const arriving = {
        'after the failed add': {earlier: [], later: [security]},
        'before the failed add': {earlier: [security], later: []},
      }[securityArrives];
      const [earlier] = addFindings(context, 'review', [
        unrelated,
        ...arriving.earlier,
      ]);

      // The listing, not the security finding's arrival, must be what marks it.
      expect(earlier!.isSecurity).toBe(false);

      head = 'e'.repeat(40);
      listing = answer;

      expect(
        addFindings(context, 'fix-review-1', [{...unrelated, id: earlier!.id}])
      ).toEqual([]);

      listing = 'succeeds';
      head = 'f'.repeat(40);
      // An empty add lists nothing, so with the security finding already
      // there the failed add is the last one that could mark anything.
      addFindings(context, 'fix-review-2', arriving.later);

      expectEveryFindingWithheld(context);
    }
  );

  test.each(['ls-files', 'diff'])(
    'keeps withholding every file once a listing succeeds after %s timed out',
    (verb) => {
      let listing: ListingAnswer = 'times out';
      const context = timedListingContext(() => ({listing, verb}));

      addFindings(context, 'review', [
        {...security, file: `"${SPACED_FILE}"`},
        {file: SPACED_FILE, summary: 'the same issue, reported again'},
        unrelated,
      ]);
      listing = 'succeeds';
      addFindings(context, 'fix-review-1', [
        {file: 'src/b.ts', summary: 'a later one'},
      ]);

      expect(
        context.state.findings.map((finding) => finding.isSecurity)
      ).toEqual([true, true, true, true]);
    }
  );

  // `ls-files` runs only for the run's first listing, so a failure after the
  // head moves is the diff's alone.
  test.each<{
    answer: ListingAnswer;
    failsOn: 'a moved head' | 'the first add';
    securityArrives: 'after the listing succeeds' | 'with the failed add';
    verb: 'diff' | 'ls-files';
  }>(
    (['times out', 'fails'] as const).flatMap((answer) =>
      (['after the listing succeeds', 'with the failed add'] as const).flatMap(
        (securityArrives) =>
          (
            [
              {failsOn: 'the first add', verb: 'ls-files'},
              {failsOn: 'the first add', verb: 'diff'},
              {failsOn: 'a moved head', verb: 'diff'},
            ] as const
          ).map((listed) => ({...listed, answer, securityArrives}))
      )
    )
  )(
    'keeps withholding every file once a listing succeeds: $verb $answer on $failsOn, security finding $securityArrives',
    ({answer, failsOn, securityArrives, verb}) => {
      let head = HEAD;
      let listing: ListingAnswer = 'succeeds';
      const context = timedListingContext(() => ({head, listing, verb}));
      // An empty add lists nothing, so the failed add is then the first one.
      const earlier = {
        'a moved head': [{file: 'src/b.ts', summary: 'an earlier report'}],
        'the first add': [],
      }[failsOn];
      const arriving = {
        'after the listing succeeds': {failed: [], recovered: [security]},
        'with the failed add': {failed: [security], recovered: []},
      }[securityArrives];

      addFindings(context, 'review', earlier);
      head = 'e'.repeat(40);
      listing = answer;
      addFindings(context, 'fix-review-1', [unrelated, ...arriving.failed]);
      listing = 'succeeds';
      head = 'f'.repeat(40);
      addFindings(context, 'fix-review-2', [
        {file: 'src/b.ts', summary: 'a later report'},
        ...arriving.recovered,
      ]);

      expectEveryFindingWithheld(context);
    }
  );
});

// A model call wrapper that keeps each call's record, as the driver does.
const recording = (call: FlowContext['call']) => {
  const calls: ModelCallRecord[] = [];

  return {
    call: async (...input: Parameters<FlowContext['call']>) => {
      const result = await call(...input);

      calls.push(result.record);

      return result;
    },
    calls,
  };
};

const publicRulings = (context: FlowContext): string[] =>
  publicRunText(context.state.rulings, [], context.state.findings).rulings;

// The public text a run publishes, built after a stage marked the finding
// security only once the judge or challenger had already named it.
const publishedAfterLateMark = (
  context: FlowContext,
  calls: readonly ModelCallRecord[]
): string => {
  addFindings(context, 'fix-review-1', [
    {file: 'src/a.ts', security: true, summary: 'flagged'},
  ]);

  const text = publicRunText(
    context.state.rulings,
    calls,
    context.state.findings
  );

  return JSON.stringify(text);
};

describe('a security finding added after one in the same file', () => {
  test('keeps the earlier finding out of the judge ruling', async () => {
    const context = worldContext(
      worldEffects(newWorld()),
      scriptedCalls([
        () => ({structured: {decision: 'park', reasoning: 'the open hole'}}),
      ]).call
    );
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', line: 12, summary: 'the earlier plain report'},
    ]);

    expect(earlier?.isSecurity).toBe(false);
    addFindings(context, 'fix-review-1', [
      {file: 'src/a.ts', security: true, summary: 'flagged'},
    ]);
    expect(earlier?.isSecurity).toBe(true);

    await judgeFinding(context, earlier!, 'still standing');

    expect(publicRulings(context)).toEqual([
      'Judge on a security finding: park.',
    ]);
  });

  test.each(STAGES)(
    'raised by the %s stage, keeps the earlier findings out of the judge ruling',
    async (stage) => {
      const reasoning = 'the open hole';
      const context = worldContext(
        worldEffects(newWorld()),
        scriptedCalls([
          () => ({structured: {decision: 'park', reasoning}}),
          () => ({structured: {decision: 'park', reasoning}}),
        ]).call
      );
      const earlier = [
        ...addFindings(context, 'review', [
          {file: 'src/a.ts', line: 12, summary: 'the earlier plain report'},
        ]),
        ...addFindings(context, 'ci', [
          {file: 'src/a.ts', line: 40, summary: 'a second plain report'},
        ]),
      ];

      expect(earlier.map((finding) => finding.isSecurity)).toEqual([
        false,
        false,
      ]);
      addFindings(context, stage, [
        {file: 'src/a.ts', security: true, summary: 'flagged'},
      ]);
      expect(earlier.map((finding) => finding.isSecurity)).toEqual([
        true,
        true,
      ]);

      for (const finding of earlier) {
        await judgeFinding(context, finding, 'still standing');
      }

      expect(publicRulings(context)).toEqual([
        'Judge on a security finding: park.',
        'Judge on a security finding: park.',
      ]);
    }
  );
});

describe('a security finding added after a ruling on a finding in its file', () => {
  test('keeps the earlier judge ruling and its step label free of the id, location and reasoning', async () => {
    const reasoning = 'the open hole';
    const {call, calls} = recording(
      scriptedCalls([() => ({structured: {decision: 'park', reasoning}})]).call
    );
    const context = worldContext(worldEffects(newWorld()), call);
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', line: 12, severity: 'Major', summary: 'plain'},
    ]);

    await judgeFinding(context, earlier!, 'still standing');
    expect(JSON.stringify(calls)).toContain(earlier!.id);

    const published = publishedAfterLateMark(context, calls);

    expect(publicRulings(context)).toEqual([
      'Judge on a security finding: park.',
    ]);

    for (const leak of [earlier!.id, 'src/a.ts', reasoning]) {
      expect(published).not.toContain(leak);
    }
  });

  test('keeps the earlier challenger step label free of the id', async () => {
    const {call, calls} = recording(
      scriptedCalls([() => ({result: 'STANDS the guard is missing'})]).call
    );
    const context = worldContext(worldEffects(newWorld()), call);
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', line: 12, severity: 'Major', summary: 'plain'},
    ]);

    await challengeFindings(context, [earlier!], {settleConflicts});
    expect(calls.map((record) => record.label)).toEqual([
      `Second look: ${earlier!.id}`,
    ]);

    const published = publishedAfterLateMark(context, calls);

    expect(published).toContain('Second look: a security finding');
    expect(published).not.toContain(earlier!.id);
  });

  test('leaves an id that only starts with a security finding id unredacted', () => {
    const findings = [
      {file: 'src/a.ts', id: 'review#1', isSecurity: true},
      {file: 'src/b.ts', id: 'review#10', isSecurity: false},
    ] as unknown as Finding[];
    const calls = [{label: 'Second look: review#10'}] as ModelCallRecord[];

    expect(publicRunText([], calls, findings).calls[0]?.label).toBe(
      'Second look: review#10'
    );
  });
});

describe('a security finding that is refuted', () => {
  test('takes back the mark it gave the other findings in its file', () => {
    const context = flowContext();
    const [plain, flagged] = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'plain'},
      {file: 'src/a.ts', security: true, summary: 'flagged'},
    ]);

    expect(plain?.isSecurity).toBe(true);
    flagged!.outcome = 'refuted';
    addFindings(context, 'ci', []);

    expect([plain?.isSecurity, flagged?.isSecurity]).toEqual([false, true]);
  });

  test('settles the leftover of a finding whose cover was refuted after the last add', () => {
    const context = flowContext();
    const [, flagged] = addFindings(context, 'review', [
      {file: 'src/a.ts', severity: 'Minor', summary: 'plain'},
      {file: 'src/a.ts', security: true, summary: 'flagged'},
    ]);

    flagged!.outcome = 'refuted';
    settleLeftovers(context);

    expect(context.state.leftovers.map((entry) => entry.summary)).toEqual([
      'plain',
    ]);
  });

  test('leaves a refuted finding out of the unfixed security record', () => {
    const context = flowContext();
    const [plain] = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'plain'},
      {file: 'src/a.ts', security: true, summary: 'flagged'},
    ]);

    plain!.outcome = 'refuted';

    expect(context.state.findings.filter(isUnfixedSecurity)).toHaveLength(1);
  });

  test('keeps a refuted flagged finding in the unfixed security record', () => {
    const context = flowContext();
    const [flagged] = addFindings(context, 'review', [
      {file: 'src/a.ts', security: true, summary: 'flagged'},
    ]);

    flagged!.outcome = 'refuted';

    expect(context.state.findings.filter(isUnfixedSecurity)).toEqual([flagged]);
  });
});

describe('a scoped review that re-reports a finding by its id', () => {
  test('adds no duplicate and reopens a fixed finding', () => {
    const context = flowContext();
    const [open, fixed] = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'open one'},
      {file: 'src/b.ts', summary: 'fixed one'},
    ]);

    fixed!.outcome = 'fixed';

    const added = addFindings(context, 'fix-review-1', [
      {file: 'src/a.ts', id: open!.id, summary: 'open one'},
      {file: 'src/b.ts', id: fixed!.id, summary: 'fixed one'},
      {file: 'src/c.ts', summary: 'new one'},
    ]);

    expect(added.map((finding) => finding.summary)).toEqual(['new one']);
    expect(context.state.findings).toHaveLength(3);
    expect([open?.outcome, fixed?.outcome]).toEqual(['open', 'open']);
  });

  test('adds an entry reusing an id for another file as a new finding', () => {
    const context = flowContext();
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', severity: 'Minor', summary: 'the earlier one'},
    ]);

    const added = addFindings(context, 'fix-review-1', [
      {
        file: 'src/b.ts',
        id: earlier!.id,
        severity: 'Major',
        summary: 'another defect',
      },
    ]);

    expect(added.map((finding) => finding.summary)).toEqual(['another defect']);
    expect(earlier?.severity).toBe('Minor');
  });

  test.each(PREFIX_SHARING_PAIRS)(
    'adds an id reused from %s for %s as a new finding',
    (first, second) => {
      const context = flowContext();
      const [earlier] = addFindings(context, 'review', [
        {file: first, summary: 'the earlier one'},
      ]);

      earlier!.outcome = 'fixed';

      const added = addFindings(context, 'fix-review-1', [
        {file: second, id: earlier!.id, summary: 'another defect'},
      ]);

      expect(added.map((finding) => finding.summary)).toEqual([
        'another defect',
      ]);
      expect(earlier?.outcome).toBe('fixed');
    }
  );

  test('notes what a re-report says on the original', () => {
    const context = flowContext();
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'the earlier wording'},
    ]);

    addFindings(context, 'fix-review-1', [
      {file: 'src/a.ts', id: earlier!.id, summary: 'what is still wrong'},
    ]);

    expect(earlier?.notes).toEqual(['re-reported as: what is still wrong']);
  });

  test('absorbs a re-report whose file is blank', () => {
    const context = flowContext();
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'the earlier one'},
    ]);

    earlier!.outcome = 'fixed';

    const added = addFindings(context, 'fix-review-1', [
      {file: ' ', id: earlier!.id},
    ]);

    expect(added).toEqual([]);
    expect(earlier?.outcome).toBe('open');
  });

  test('gives an original with no file the one an unflagged re-report names', () => {
    const context = flowContext();
    const [earlier] = addFindings(context, 'ci', [
      {file: '', summary: 'the build fails'},
    ]);

    const added = addFindings(context, 'fix-review-1', [
      {file: 'src/x.ts', id: earlier!.id},
    ]);

    expect(added).toEqual([]);
    expect(earlier?.file).toBe('src/x.ts');
  });

  test('notes every reopening of a finding reported after its fix', () => {
    const context = flowContext();
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'the earlier one'},
    ]);

    for (const step of ['fix-review-1', 'fix-review-2']) {
      earlier!.outcome = 'fixed';
      addFindings(context, step, [{file: 'src/a.ts', id: earlier!.id}]);
    }

    expect(earlier?.notes).toEqual([
      're-reported after its fix',
      're-reported after its fix',
    ]);
  });

  test('notes a repeated re-report once', () => {
    const context = flowContext();
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', summary: 'the earlier wording'},
    ]);
    const reReport = {
      file: 'src/a.ts',
      id: earlier!.id,
      summary: 'what is still wrong',
    };

    addFindings(context, 'fix-review-1', [reReport]);
    addFindings(context, 'fix-review-2', [reReport]);

    expect(earlier?.notes).toEqual(['re-reported as: what is still wrong']);
  });

  test('carries its security flag and higher severity onto the original', () => {
    const context = flowContext();
    const [earlier] = addFindings(context, 'review', [
      {file: 'src/a.ts', severity: 'Minor', summary: 'plain'},
    ]);

    addFindings(context, 'fix-review-1', [
      {file: 'src/a.ts', id: earlier!.id, security: true, severity: 'Major'},
    ]);

    expect(context.state.findings).toHaveLength(1);
    expect([earlier?.isSecurity, earlier?.severity]).toEqual([true, 'Major']);
    expect(context.effects.files.has(SEEN)).toBe(true);
  });

  test('keeps the severity on an unknown value or after a downgrade', () => {
    const context = flowContext();
    const [unknown, downgraded] = addFindings(context, 'review', [
      {file: 'src/a.ts', severity: 'Minor', summary: 'first'},
      {file: 'src/b.ts', severity: 'Minor', summary: 'second'},
    ]);

    downgraded!.challenger = 'downgrade';

    addFindings(context, 'fix-review-1', [
      {file: 'src/a.ts', id: unknown!.id, severity: 'nit'},
      {file: 'src/b.ts', id: downgraded!.id, severity: 'Major'},
    ]);

    expect([unknown?.severity, downgraded?.severity]).toEqual([
      'Minor',
      'Minor',
    ]);
  });
});

describe('the pull request security marker', () => {
  test('a raised security finding writes it before anything publishes', () => {
    const context = flowContext();

    expect(context.effects.files.has(SEEN)).toBe(false);
    addFindings(context, 'review', [
      {file: 'src/a.ts', security: true, summary: 'first'},
    ]);

    expect(context.effects.files.has(SEEN)).toBe(true);
  });

  test('a run with no security finding writes none', () => {
    const context = flowContext();

    addFindings(context, 'review', [{file: 'src/a.ts', summary: 'plain'}]);

    expect(context.effects.files.has(SEEN)).toBe(false);
  });
});

const finding = (overrides: Partial<Finding>): Finding => ({
  category: 'defect',
  failureScenario: 'a failure',
  file: 'src/a.ts',
  id: 'review#1',
  isSecurity: false,
  line: 3,
  notes: [],
  outcome: 'recorded',
  severity: 'Minor',
  source: 'review',
  summary: 'a summary',
  ...overrides,
});

const published = (overrides: Partial<AuditSummary>): FakeEffects => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), summary(overrides));

  return effects;
};

describe('a security finding file spelled another way', () => {
  test.each([
    './src/a.ts',
    'src//a.ts',
    'src/./a.ts',
    'src/lib/../a.ts',
    ' src/a.ts ',
    'src/a.ts:12',
    'src/a.ts:12-20',
    'src/a.ts:12:5',
    'src/a.ts#L12',
    'src/a.ts#L12-L20',
    '/tree/src/a.ts',
    '/tree/src/a.ts:12',
    ' /tree/src/a.ts',
    'a/src/a.ts',
    'b/src/a.ts',
    'src/a.ts:12,40',
    'src/a.ts:12, 40',
    'src/a.ts#L12C5',
    'src/a.ts (line 12)',
    'src/a.ts, lines 12-20',
    'src/a.ts/',
    ' src/a.ts',
    'src/a.ts(12,5)',
    'src/a.ts:L12',
    'src/a.ts line 12',
    'src/a.ts (lines 12-20)',
    'b/src/a.ts:12',
    ' a/src/a.ts',
    'src/a.ts:12–20',
    'src/a.ts#L12–L20',
    'src/a.ts:12 (line 12)',
    'src/a.ts (in handleLogin)',
    'src/a.ts:handleLogin',
    'src/a.ts:',
    'src/a.ts lines 12 and 20',
    '`src/a.ts`',
    '`src/a.ts:12`',
    '"src/a.ts"',
    "'src/a.ts'",
    '“src/a.ts”',
    '‘src/a.ts’',
    '"src/a.ts":12',
    "'src/a.ts' line 12",
    '`src/a.ts` (line 12)',
    '"src/a.ts", lines 12-20',
    'src/a.ts[12]',
    'src/a.ts@L12',
    'src/a.ts;12',
    'src/a.ts—line 12',
    '@src/a.ts',
    '@src/a.ts:12',
    'src/a.ts.',
    'src/a.ts@line 12',
    '"/tree/src/a.ts"',
    '`/tree/src/a.ts:12`',
  ])(
    'keeps a finding out of the public summary when the same file is spelled %s',
    (spelled) => {
      // The odd spelling on the plain report, then on the security one.
      for (const [flaggedFile, plainFile] of [
        ['src/a.ts', spelled],
        [spelled, 'src/a.ts'],
      ]) {
        const context = flowContext();

        addFindings(context, 'review', [
          {file: flaggedFile, security: true, summary: 'the flagged report'},
          {file: 'src/z.ts', summary: 'an unrelated note'},
        ]);

        const [added] = addFindings(context, 'pr-review', [
          {file: plainFile, summary: 'the plain report'},
        ]);

        expect(added?.isSecurity).toBe(true);

        const effects = published({
          findings: context.state.findings,
          reason: 'a park',
          verdict: 'parked',
        });
        const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

        expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
          'the plain report'
        );
        // The unrelated finding shows the comment does list findings.
        expect(comment).toContain('path=src/z.ts');
        expect(comment).not.toContain('the plain report');
        expect(comment).not.toContain('the flagged report');
      }
    }
  );
});

describe('two paths that share a prefix up to a space or bracket', () => {
  test.each(PREFIX_SHARING_PAIRS)(
    'publishes the finding in %s apart from one flagged in %s',
    (other, flagged) => {
      const context = flowContext();

      addFindings(context, 'review', [
        {file: flagged, security: true, summary: 'flagged'},
      ]);

      const [added] = addFindings(context, 'pr-review', [
        {file: `${other}:12`, summary: 'another page'},
      ]);

      expect(added?.isSecurity).toBe(false);
    }
  );

  describe.each([
    ['wiki/decisions/Next.js Upgrade.md', 'wiki/decisions/Next.js Setup.md'],
    ['wiki/decisions/Next.js upgrade.md', 'wiki/decisions/Next.js setup.md'],
  ])('a security finding in %s, beside one in %s', (flagged, plain) => {
    test.each([
      ['bare', (file: string) => file],
      ['with a line', (file: string) => `${file}:12`],
      ['quoted with a line', (file: string) => `"${file}", line 12`],
    ])(
      'keeps only the same whole file out of the public summary, spelled %s',
      (_label, spelled) => {
        const context = flowContext();

        addFindings(context, 'review', [
          {file: flagged, security: true, summary: 'the flagged report'},
        ]);

        const [other, same] = addFindings(context, 'pr-review', [
          {file: spelled(plain), summary: 'the other page report'},
          {file: spelled(flagged), summary: 'the same page report'},
        ]);

        expect(other?.isSecurity).toBe(false);
        expect(same?.isSecurity).toBe(true);

        const effects = published({
          findings: context.state.findings,
          reason: 'a park',
          verdict: 'parked',
        });
        const comment = effects.files.get(`${FOLDER}/pr-comment.md`);
        const local = effects.files.get(`${RECORDS}/security-12.json`);

        expect(local).toContain('the same page report');
        expect(local).toContain('the flagged report');
        expect(comment).toContain('the other page report');
        expect(comment).not.toContain('the same page report');
        expect(comment).not.toContain('the flagged report');
        // The comment writes a space in a path as `-`.
        expect(comment).toContain(
          `path=${spelled(plain).replaceAll(' ', '-')}`
        );
        expect(comment).not.toContain(flagged.replaceAll(' ', '-'));
      }
    );
  });

  test.each([
    '`wiki/concepts/GitHub Labels.md`',
    'wiki/concepts/GitHub Labels.md:12',
    'wiki/concepts/GitHub Labels.md (line 12)',
    '"wiki/concepts/GitHub Labels.md", lines 12-20',
  ])('matches the whole path spelled %s', (spelled) => {
    const context = flowContext();

    addFindings(context, 'review', [
      {
        file: 'wiki/concepts/GitHub Labels.md',
        security: true,
        summary: 'flagged',
      },
    ]);

    const [added] = addFindings(context, 'pr-review', [
      {file: spelled, summary: 'the plain report'},
    ]);

    expect(added?.isSecurity).toBe(true);
  });
});

describe('a cited file beside another file or a location', () => {
  test.each([
    ['README.md or CLAUDE.md', 'README.md'],
    ['CLAUDE.md vs AGENTS.md', 'CLAUDE.md'],
    ['README.md & CHANGELOG.md', 'README.md'],
    ['`README.md or CLAUDE.md`', 'README.md'],
    ['`a.ts and b.md`', 'a.ts'],
    ['a.ts documented in README.md', 'a.ts'],
    ['a.ts see README.md', 'a.ts'],
    ['a.ts lines 3-5', 'a.ts'],
    ['line 12 of a.ts', 'a.ts'],
    ['see a.ts', 'a.ts'],
  ])('reads %s as %s and keeps it out of the public summary', (cited, file) => {
    const context = flowContext();

    addFindings(context, 'review', [
      {file, security: true, summary: 'the flagged report'},
      {file: 'src/z.ts', summary: 'an unrelated note'},
    ]);

    addFindings(context, 'pr-review', [
      {file: cited, summary: 'the plain report'},
    ]);

    const effects = published({
      findings: context.state.findings,
      reason: 'a park',
      verdict: 'parked',
    });
    const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

    expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
      'the plain report'
    );
    // The unrelated finding shows the comment does list findings.
    expect(comment).toContain('path=src/z.ts');
    expect(comment).not.toContain('the plain report');
    expect(comment).not.toContain('the flagged report');
    expect(citedPath(cited)).toBe(file);
    expect(comparableFile(cited)).toBe(file);
  });
});

describe('a re-report of an earlier finding that flags it security', () => {
  test.each([
    {name: 'an open finding, same file', outcome: 'open', reported: 'src/a.ts'},
    {
      name: 'a fixed finding, same file',
      outcome: 'fixed',
      reported: 'src/a.ts',
    },
    {
      name: 'an open finding, another file',
      outcome: 'open',
      reported: 'src/b.ts',
    },
    {
      name: 'a fixed finding, another file',
      outcome: 'fixed',
      reported: 'src/b.ts',
    },
    {name: 'an open finding, no file', outcome: 'open', reported: ''},
  ] as const)(
    'keeps it local and writes the marker: $name',
    async ({outcome, reported}) => {
      const reasoning = 'the open hole';
      const upstream = worldEffects(newWorld());
      const context = worldContext(
        upstream,
        scriptedCalls([() => ({structured: {decision: 'park', reasoning}})])
          .call,
        {pr: 12}
      );
      const [earlier] = addFindings(context, 'review', [
        {file: 'src/a.ts', severity: 'Minor', summary: 'the earlier report'},
        {file: 'src/z.ts', summary: 'an unrelated note'},
      ]);

      await judgeFinding(context, earlier!, 'still standing');
      earlier!.outcome = outcome;

      expect(upstream.files.has(SEEN)).toBe(false);
      expect(publicRulings(context).join('\n')).toContain(reasoning);

      addFindings(context, 'fix-review-1', [
        {
          file: reported,
          id: earlier!.id,
          security: true,
          severity: 'Major',
          summary: 'the earlier report',
        },
      ]);

      expect([earlier!.isSecurity, earlier!.severity]).toEqual([true, 'Major']);
      expect(upstream.files.has(SEEN)).toBe(true);

      const rulings = publicRulings(context);
      const effects = published({
        findings: context.state.findings,
        reason: 'a park',
        rulings,
        verdict: 'parked',
      });
      const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

      expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
        'the earlier report'
      );
      // The unrelated finding shows the comment does list findings.
      expect(comment).toContain('path=src/z.ts');

      for (const keptLocal of [
        'the earlier report',
        'path=src/a.ts',
        `${earlier!.id} `,
        reasoning,
      ]) {
        expect(comment).not.toContain(keptLocal);
        expect(rulings.join('\n')).not.toContain(keptLocal);
      }
    }
  );
});

describe('a re-report of a security finding that names no file', () => {
  test.each([
    {isFlaggedAgain: false, outcome: 'open'},
    {isFlaggedAgain: true, outcome: 'open'},
    {isFlaggedAgain: false, outcome: 'fixed'},
    {isFlaggedAgain: true, outcome: 'fixed'},
  ] as const)(
    'names no file onto it, so it keeps covering every file: $outcome finding, re-report flagged $isFlaggedAgain',
    ({isFlaggedAgain, outcome}) => {
      const context = flowContext();
      const [earlier] = addFindings(context, 'review', [
        {security: true, summary: 'the flagged report'},
      ]);

      earlier!.outcome = outcome;

      addFindings(context, 'fix-review-1', [
        {file: 'src/x.ts', id: earlier!.id, security: isFlaggedAgain},
      ]);

      expect(earlier?.file).toBe('');

      const [later] = addFindings(context, 'pr-review', [
        {file: 'src/z.ts', summary: 'a plain report elsewhere'},
      ]);

      expect(later?.isSecurity).toBe(true);

      const effects = published({
        findings: context.state.findings,
        reason: 'a park',
        verdict: 'parked',
      });
      const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

      expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
        'a plain report elsewhere'
      );
      expect(comment).not.toContain('a plain report elsewhere');
      expect(comment).not.toContain('path=src/z.ts');
    }
  );
});

describe('the publish backstop keeps findings marked security out of the public summary', () => {
  test('a finding added before a security finding in its file is kept local', () => {
    const effects = published({
      findings: [
        finding({id: 'pr-review#1', summary: 'the earlier plain report'}),
        finding({id: 'review#2', isSecurity: true, summary: 'the flagged one'}),
      ],
      reason: 'a park',
      verdict: 'parked',
    });

    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
      'the earlier plain report'
    );
    expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
      'the earlier plain report'
    );
  });

  test('with a security finding that names no file, no finding is published', () => {
    const effects = published({
      findings: [
        finding({file: 'src/b.ts', id: 'ci#1', summary: 'a plain CI note'}),
        finding({file: '', id: 'review#2', isSecurity: true}),
      ],
      reason: 'a park',
      verdict: 'parked',
    });

    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
      'a plain CI note'
    );
  });
});

describe('a cited file matched against the files the repository tracks', () => {
  const TRACKED = [
    'a.ts',
    'src/Next.js',
    'src/Next.js Upgrade.ts',
    'src/a b.ts',
    'src/a b.tsx',
  ];
  const DELETED = ['old/Gone.js Page.ts'];

  const trackingContext = (
    alsoTracked: string[] = []
  ): FlowContext & {effects: FakeEffects} => {
    const context = flowContext();
    const effects = fakeEffects({
      onRun: (call) => {
        if (call.args.includes('ls-files'))
          return ok(`${[...TRACKED, ...alsoTracked].join('\0')}\0`);

        if (call.args.includes('--diff-filter=D')) {
          return ok(`${DELETED.join('\0')}\0`);
        }

        return ok(`${HEAD}\n`);
      },
    });

    return {...context, effects};
  };

  test.each([
    [
      'quoted and bare spellings',
      '`src/Next.js Upgrade.ts`',
      'src/Next.js Upgrade.ts',
    ],
    ['a bare name and its quoted location note', 'a.ts', '`see a.ts`'],
    [
      'spellings of a file the branch deleted',
      '"old/Gone.js Page.ts"',
      'old/Gone.js Page.ts:4',
    ],
  ])('%s match one file', (_label, flagged, plain) => {
    const context = trackingContext();

    addFindings(context, 'review', [
      {file: flagged, security: true, summary: 'flagged'},
    ]);

    const [added] = addFindings(context, 'pr-review', [
      {file: plain, summary: 'the plain report'},
    ]);

    expect(added?.isSecurity).toBe(true);
  });

  test('an untracked first path keeps its own key over a tracked file its note names', () => {
    const context = trackingContext();

    addFindings(context, 'review', [
      {file: 'src/a.test.ts', security: true, summary: 'flagged'},
    ]);

    const [added] = addFindings(context, 'pr-review', [
      {file: '`src/a.test.ts` (no test for a.ts)', summary: 'the plain report'},
    ]);

    expect(added?.trackedFile).toBeUndefined();
    expect(added?.isSecurity).toBe(true);
  });

  test.each([
    {name: 'src/a.test.ts', noted: '`src/a.test.ts` (no test for a.ts)'},
    {name: 'Dockerfile', noted: 'Dockerfile (copies a.ts)'},
    {name: 'Dockerfile', noted: '`Dockerfile` (copies a.ts)'},
    {name: 'Dockerfile', noted: 'Dockerfile, which copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile; copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile — copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile:12 copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile line 12 copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile: copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile - copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile (copies a.ts).'},
    {name: 'Dockerfile', noted: 'Dockerfile: a.ts is never copied'},
    {name: 'Dockerfile', noted: 'Dockerfile - a.ts is never copied'},
    {name: 'Makefile', noted: 'Makefile copies a.ts'},
    {name: 'LICENSE', noted: 'LICENSE omits a.ts'},
    {name: 'scripts/deploy', noted: 'scripts/deploy (copies a.ts)'},
    {name: 'scripts/deploy', noted: 'scripts/deploy copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile#L12 copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile@L12 copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile L12: copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile:L12 copies a.ts'},
    {name: 'Dockerfile', noted: 'Dockerfile L12 copies a.ts'},
    {name: 'justfile', noted: 'justfile#L12 copies a.ts'},
    {name: 'justfile', noted: 'justfile@L12 copies a.ts'},
    {name: 'justfile', noted: 'justfile L12 copies a.ts'},
    {name: 'justfile', noted: 'justfile:L12 copies a.ts'},
    {name: 'scripts/deploy', noted: 'scripts/deploy#L12 copies a.ts'},
    {name: 'scripts/deploy', noted: 'scripts/deploy@L12 copies a.ts'},
    {name: 'scripts/deploy', noted: 'scripts/deploy L12 copies a.ts'},
    {name: 'scripts/deploy', noted: 'scripts/deploy:L12 copies a.ts'},
    {name: '`Copy of a.ts`', noted: '"Copy of a.ts"'},
    {name: '"Copy of a.ts"', noted: '`Copy of a.ts`'},
    {name: '"Copy of a.ts"', noted: "'Copy of a.ts'"},
    {name: '"Copy of a.ts"', noted: '“Copy of a.ts”'},
    {name: '"Copy of a.ts"', noted: '‘Copy of a.ts’'},
    {name: '"Copy of a.ts"', noted: '"Copy of a.ts":12'},
    {name: '"Copy of a.ts"', noted: '"Copy of a.ts", line 12'},
    {name: '"Copy of a.ts"', noted: 'see "Copy of a.ts"'},
    {name: '"Copy - a.ts"', noted: '`Copy - a.ts`'},
    {name: '"Copy of src/a b.ts"', noted: '`Copy of src/a b.ts`'},
  ])(
    'an untracked first name keeps its own key over a tracked file its note names: $noted',
    ({name, noted}) => {
      const context = trackingContext();

      addFindings(context, 'review', [
        {file: name, security: true, summary: 'the flagged report'},
        {file: 'src/z.ts', summary: 'an unrelated note'},
      ]);

      const [added] = addFindings(context, 'pr-review', [
        {file: noted, summary: 'the plain report'},
      ]);

      expect(added?.trackedFile).toBeUndefined();
      expect(added?.isSecurity).toBe(true);

      const effects = published({
        findings: context.state.findings,
        reason: 'a park',
        verdict: 'parked',
      });
      const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

      expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
        'the plain report'
      );
      // The unrelated finding shows the comment does list findings.
      expect(comment).toContain('path=src/z.ts');
      expect(comment).not.toContain('the plain report');
    }
  );

  test.each([
    {
      cited: '/OneDrive - Acme/repo/src/a b.ts:3',
      tracked: 'src/a b.ts',
    },
    {
      cited: '/OneDrive - Acme/repo/wiki/Stories as Tests.md',
      tracked: 'wiki/Stories as Tests.md',
    },
    {
      cited: '/OneDrive - Acme/repo/wiki/Next.js Upgrade.md',
      tracked: 'wiki/Next.js Upgrade.md',
    },
    {
      cited: '/OneDrive - Acme/repo/bin/Build Script',
      tracked: 'bin/Build Script',
    },
    {
      cited: '/work/repo/wiki/Stories as Tests.md',
      root: '/work/repo',
      tracked: 'wiki/Stories as Tests.md',
    },
    {
      cited: '/OneDrive - Acme/repo/src/a.ts',
      // The audited worktree is inside the main checkout, which is cited here.
      mainRoot: '/OneDrive - Acme/repo/src',
      root: '/OneDrive - Acme/repo/src/.claude/worktrees/x',
      tracked: 'a.ts',
    },
  ])(
    'stores the whole spaced path of the absolute citation $cited and keeps it out of the public summary',
    ({cited, mainRoot = '/main', root = '/OneDrive - Acme/repo', tracked}) => {
      const context = {...trackingContext([tracked]), mainRoot, root};

      addFindings(context, 'review', [
        {file: tracked, security: true, summary: 'the flagged report'},
        {file: 'src/z.ts', summary: 'an unrelated note'},
      ]);

      const [added] = addFindings(context, 'pr-review', [
        {file: cited, summary: 'the absolute report'},
      ]);

      expect(added?.file).toBe(tracked);
      expect(added?.trackedFile).toBe(tracked);

      const effects = published({
        findings: context.state.findings,
        reason: 'a park',
        verdict: 'parked',
      });
      const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

      expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
        'the absolute report'
      );
      // The unrelated finding shows the comment does list findings.
      expect(comment).toContain('path=src/z.ts');
      expect(comment).not.toContain('the absolute report');
      expect(comment).not.toContain(tracked);
    }
  );

  test('both tracked-file listings run under a deadline', () => {
    const context = trackingContext();

    addFindings(context, 'review', [{file: 'src/a.ts', summary: 'a note'}]);

    const listings = context.effects.runs.filter(
      ({args}) => args.includes('ls-files') || args.includes('--diff-filter=D')
    );

    expect(listings).toHaveLength(2);
    expect(
      listings.every(({options}) => (options?.timeoutSeconds ?? 0) > 0)
    ).toBe(true);
  });

  test('the tracked files are listed once per run and take a later commit file', () => {
    let head = HEAD;
    const context = {
      ...flowContext(),
      effects: fakeEffects({
        onRun: (call) => {
          if (call.args.includes('ls-files'))
            return ok(`${TRACKED.join('\0')}\0`);

          if (call.args.includes('--diff-filter=D')) {
            return ok(`${DELETED.join('\0')}\0`);
          }

          if (call.args.includes('diff')) return ok('src/new file.ts\0');

          return ok(`${head}\n`);
        },
      }),
    };
    const listings = (): number =>
      context.effects.runs.filter(({args}) => args.includes('ls-files')).length;

    addFindings(context, 'review', [{file: 'src/a.ts', summary: 'one'}]);
    addFindings(context, 'pr-review', [{file: 'a.ts', summary: 'two'}]);

    expect(listings()).toBe(1);

    head = 'e'.repeat(40);
    const [added] = addFindings(context, 'pr-review', [
      {file: '`src/new file.ts`, line 3', summary: 'three'},
    ]);

    expect(listings()).toBe(1);
    expect(added?.trackedFile).toBe('src/new file.ts');
  });

  test.each([
    {first: HEAD, later: 'e'.repeat(64), name: 'the head is a SHA-256 id'},
    {first: HEAD, later: undefined, name: 'the head cannot be read'},
  ])('takes a later commit file when $name', ({first, later}) => {
    let head: string | undefined = first;
    const context = {
      ...flowContext(),
      effects: fakeEffects({
        onRun: (call) => {
          if (call.args.includes('ls-files'))
            return ok(`${TRACKED.join('\0')}\0`);

          if (call.args.includes('--diff-filter=D')) return ok('');

          if (call.args.includes('diff')) return ok('src/new file.ts\0');

          return head === undefined ? fail() : ok(`${head}\n`);
        },
      }),
    };

    addFindings(context, 'review', [{file: 'src/a.ts', summary: 'one'}]);
    head = later;
    const [added] = addFindings(context, 'pr-review', [
      {file: '`src/new file.ts`, line 3', summary: 'two'},
    ]);

    expect(added?.trackedFile).toBe('src/new file.ts');
  });

  test.each([
    {first: HEAD, later: 'e'.repeat(64), name: 'the head is a SHA-256 id'},
    {
      first: 'a'.repeat(64),
      later: 'e'.repeat(64),
      name: 'the head moves between two SHA-256 ids',
    },
    {first: HEAD, later: undefined, name: 'the head cannot be read'},
    {first: undefined, later: undefined, name: 'the head is never read'},
  ])(
    'takes a later commit file and keeps its security finding out of the public summary when $name',
    ({first, later}) => {
      let head: string | undefined = first;
      let changed: string[] = [];
      const context = {
        ...flowContext(),
        effects: fakeEffects({
          onRun: (call) => {
            if (call.args.includes('ls-files'))
              return ok(`${TRACKED.join('\0')}\0`);

            if (call.args.includes('--diff-filter=D')) return ok('');

            if (call.args.includes('diff')) return ok(changed.join('\0'));

            return head === undefined ? fail() : ok(`${head}\n`);
          },
        }),
      };

      addFindings(context, 'review', [
        {file: 'src/z.ts', summary: 'an unrelated note'},
      ]);
      head = later;
      changed = [SPACED_FILE];

      // Bare, the spaced name is cut short, so only an index holding the new
      // file reads both spellings as one.
      const [flagged, plain] = addFindings(context, 'pr-review', [
        {file: SPACED_FILE, security: true, summary: 'the flagged report'},
        {file: `"${SPACED_FILE}"`, summary: 'the plain report'},
      ]);

      expect(flagged?.trackedFile).toBe(SPACED_FILE);
      expect(plain?.isSecurity).toBe(true);

      const effects = published({
        findings: context.state.findings,
        reason: 'a park',
        verdict: 'parked',
      });
      const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

      expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
        'the plain report'
      );
      // The unrelated finding shows the comment does list findings.
      expect(comment).toContain('path=src/z.ts');
      expect(comment).not.toContain('the plain report');
      expect(comment).not.toContain('the flagged report');
      // The comment writes a space in a path as `-`.
      expect(comment).not.toContain('Next.js');
    }
  );

  test('two tracked files sharing a prefix up to an extension stay apart', () => {
    const context = trackingContext();

    addFindings(context, 'review', [
      {file: 'src/a b.tsx', security: true, summary: 'flagged'},
    ]);

    const [other, same] = addFindings(context, 'pr-review', [
      {file: '`src/a b.ts`, line 3', summary: 'the other file'},
      {file: 'src/a b.tsx:3', summary: 'the same file'},
    ]);

    expect(other?.isSecurity).toBe(false);
    expect(same?.isSecurity).toBe(true);
  });

  test.each([
    {alsoTracked: [], spelled: './src/Next.js Upgrade.ts'},
    {alsoTracked: [], spelled: 'a/src/Next.js Upgrade.ts'},
    {alsoTracked: [], spelled: 'b/src/Next.js Upgrade.ts'},
    {alsoTracked: [], spelled: 'src//Next.js Upgrade.ts'},
    {alsoTracked: [], spelled: '`./a/src/Next.js Upgrade.ts:12`'},
    {
      alsoTracked: ['a/src/Next.js Upgrade.ts'],
      spelled: 'a/src/Next.js Upgrade.ts',
    },
    {
      alsoTracked: ['b/src/Next.js Upgrade.ts'],
      spelled: 'b/src/Next.js Upgrade.ts',
    },
    {
      alsoTracked: ['a/src/Next.js Upgrade.ts'],
      spelled: '`./a/src/Next.js Upgrade.ts:12`',
    },
  ])(
    '$spelled matches the bare spelling of the tracked file and stays out of the public summary, also tracked: $alsoTracked',
    ({alsoTracked, spelled}) => {
      for (const [flagged, plain] of [
        [spelled, 'src/Next.js Upgrade.ts:12'],
        ['src/Next.js Upgrade.ts', spelled],
      ]) {
        const context = trackingContext(alsoTracked);

        addFindings(context, 'review', [
          {file: flagged, security: true, summary: 'the flagged report'},
          {file: 'src/z.ts', summary: 'an unrelated note'},
        ]);

        const [added] = addFindings(context, 'pr-review', [
          {file: plain, summary: 'the plain report'},
        ]);

        expect(added?.isSecurity).toBe(true);

        const effects = published({
          findings: context.state.findings,
          reason: 'a park',
          verdict: 'parked',
        });
        const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

        expect(effects.files.get(`${RECORDS}/security-12.json`)).toContain(
          'the plain report'
        );
        // The unrelated finding shows the comment does list findings.
        expect(comment).toContain('path=src/z.ts');
        expect(comment).not.toContain('the plain report');
        expect(comment).not.toContain('the flagged report');
        // The comment writes a space in a path as `-`.
        expect(comment).not.toContain('Next.js-Upgrade');
      }
    }
  );

  test('a cited value far longer than any tracked path is matched at once', () => {
    const context = trackingContext();

    const [added] = addFindings(context, 'review', [
      {file: `${'word '.repeat(20_000)}a.ts`, summary: 'long prose'},
    ]);

    expect(added?.trackedFile).toBe('a.ts');
  });

  test.each([
    {after: {exitCode: 0, listed: ['a.ts']}, name: 'the file was renamed away'},
    {after: {exitCode: 1, listed: []}, name: 'the listing failed'},
  ])('keeps one key for a file once $name', ({after}) => {
    let head = HEAD;
    let listing = {exitCode: 0, listed: TRACKED};
    const context = {
      ...flowContext(),
      effects: fakeEffects({
        onRun: (call) => {
          if (call.args.includes('ls-files') || call.args.includes('diff')) {
            const isDeletedOnly = call.args.includes('--diff-filter=D');

            return {
              ...ok(isDeletedOnly ? '' : `${listing.listed.join('\0')}\0`),
              exitCode: listing.exitCode,
            };
          }

          return ok(`${head}\n`);
        },
      }),
    };

    addFindings(context, 'review', [
      {file: 'src/Next.js Upgrade.ts', security: true, summary: 'flagged'},
    ]);
    head = 'e'.repeat(40);
    listing = after;

    const [added] = addFindings(context, 'pr-review', [
      {file: 'src/Next.js Upgrade.ts:12', summary: 'the plain report'},
    ]);

    expect(added?.trackedFile).toBe('src/Next.js Upgrade.ts');
    expect(added?.isSecurity).toBe(true);
  });

  test('a finding added while the listing failed takes its key once it succeeds', () => {
    let exitCode = 1;
    const context = {
      ...flowContext(),
      effects: fakeEffects({
        onRun: (call) => {
          if (call.args.includes('ls-files')) {
            return {...ok(`${TRACKED.join('\0')}\0`), exitCode};
          }

          return ok(call.args.includes('--diff-filter=D') ? '' : `${HEAD}\n`);
        },
      }),
    };
    const [flagged] = addFindings(context, 'review', [
      {file: 'src/Next.js Upgrade.ts', security: true, summary: 'flagged'},
    ]);

    exitCode = 0;

    const [added] = addFindings(context, 'pr-review', [
      {file: 'src/Next.js Upgrade.ts:12', summary: 'the plain report'},
    ]);

    expect(flagged?.trackedFile).toBe('src/Next.js Upgrade.ts');
    expect(added?.isSecurity).toBe(true);
  });
});
