import {describe, expect, onTestFinished, test, vi} from 'vitest';
import type {StoppingFinding} from '../accept.js';
import {
  acceptedPark,
  earlierAccepts,
  isAcceptedFinding,
  numberStopping,
  readAccepts,
} from '../accept.js';
import {auditFlow} from '../audit-flow.js';
import type {AuditSummary} from '../comment.js';
import {SUMMARY_MARKER, UNCHECKED_TEXT_PLACEHOLDER} from '../comment.js';
import {flowSteps} from '../flow-steps.js';
import {PARK_COMMENT_MARKER} from '../publish-comments.js';
import {publishVerdict} from '../publish.js';
import {REASON_TAGS} from '../reason-tags.js';
import type {Finding} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

const RECORDS = '/main/.gaia/local/protected/audit';
const STOPPING = `${RECORDS}/stopping-12.json`;
const OTHER_HEAD = 'c'.repeat(40);
const BASE = 'b'.repeat(40);

const finding = (overrides: Partial<Finding>): Finding => ({
  category: 'defect',
  failureScenario: 'a null id crashes the reader',
  file: 'src/a.ts',
  id: 'review#1',
  isSecurity: false,
  line: 3,
  notes: [],
  outcome: 'open',
  severity: 'Major',
  source: 'review',
  summary: 'the reader dereferences a null id',
  ...overrides,
});

const github = (call: RunCall): ReturnType<typeof ok> | undefined => {
  if (isGh(call, 'repo', 'view')) return ok('o/r\n');

  if (isGh(call, 'pr', 'view')) return ok(`${HEAD}\n`);

  return undefined;
};

const published = (overrides: Partial<AuditSummary>): FakeEffects => {
  const effects = fakeEffects({onRun: github});

  publishVerdict(contextFor(effects), summary(overrides));

  return effects;
};

const isReferenceScan = (call: RunCall): boolean =>
  call.args.some((argument) => argument.endsWith('machine-local-ref-lib.sh'));

const parkArguments = (effects: FakeEffects): readonly string[] =>
  effects.runs.find((run) =>
    run.args.some((argument) => argument.endsWith('autonomy-park.sh'))
  )?.args ?? [];

const stoppingFile = (
  effects: FakeEffects
): {findings: StoppingFinding[]; head: string} =>
  JSON.parse(effects.files.get(STOPPING) ?? '{}') as {
    findings: StoppingFinding[];
    head: string;
  };

// Left open after the last stage, so accepting it all clears the head.
const parked = {
  isEveryStageRun: true,
  reason: 'a confirmed Major was left open: review#2',
  stoppingFindings: [
    finding({id: 'review#2', severity: 'Major'}),
    finding({
      file: 'src/b.ts',
      id: 'review#1',
      isSecurity: true,
      severity: 'Critical',
    }),
  ],
  verdict: 'parked',
} as const;

// A park comment 4242 from an earlier run, and a failing summary post: the
// failingPost-th (1-based).
const failingSummaryPost = (
  isParkCommentUnchecked: boolean,
  failingPost: number
): FakeEffects => {
  let posts = 0;

  return fakeEffects({
    onRun: (call) => {
      if (
        isParkCommentUnchecked &&
        call.options?.input?.startsWith('**The audit stopped') === true
      ) {
        return {exitCode: 2, stderr: 'cannot scan', stdout: ''};
      }

      if (isGh(call, 'api', 'user')) return ok('someone\n');

      if (
        argvOf(call).some((argument) => argument.includes(PARK_COMMENT_MARKER))
      ) {
        return ok('4242\n');
      }

      if (argvOf(call).some((argument) => argument.startsWith('body=@'))) {
        posts += 1;

        if (posts === failingPost) return fail('offline');
      }

      return github(call);
    },
  });
};

const isParkCommentDeleted = (effects: FakeEffects): boolean =>
  effects.runs
    .map(argvOf)
    .some((argv) => argv.includes('repos/o/r/issues/comments/4242'));

describe('a park that stopped on findings', () => {
  test('numbers them most severe first in the stopping file, and the park script never comments', () => {
    const effects = published(parked);

    expect(stoppingFile(effects)).toMatchObject({
      findings: [
        {id: 'review#1', isSecurity: true, number: 1, severity: 'Critical'},
        {id: 'review#2', number: 2, severity: 'Major'},
      ],
      head: HEAD,
    });
    expect(parkArguments(effects)).toContain('--no-comment');
  });

  test('interactive: the summary comment carries what a person can do, with one accept line per finding and no park comment', () => {
    const effects = published(parked);
    const comment = effects.files.get(`${FOLDER}/pr-comment.md`) ?? '';

    expect(comment).toContain('**What you can do**');
    expect(comment).toContain('audit-accept 12 1: <why this is by design>');
    expect(comment).toContain('audit-accept 12 2: <why this is by design>');
    expect(comment).toContain(
      '> **1. Critical** · a security finding (details kept on your machine)'
    );
    expect(comment).not.toContain('src/b.ts');
    expect(effects.files.has(`${FOLDER}/park-comment.md`)).toBe(false);
  });

  test('unattended: the park script posts the rendered park comment, and the summary comment drops the block', () => {
    const effects = published({...parked, isUnattended: true});
    const park = effects.files.get(`${FOLDER}/park-comment.md`) ?? '';
    const parkCall = parkArguments(effects);

    expect(parkCall).not.toContain('--no-comment');
    expect(parkCall[parkCall.indexOf('--body-file') + 1]).toBe(
      `${FOLDER}/park-comment.md`
    );
    expect(park.startsWith('**The audit stopped')).toBe(true);
    expect(park).toContain(
      '**The audit stopped on this pull request and needs you.**'
    );
    expect(park).toContain('> **2. Major** · `src/a.ts:3`');
    expect(park).toContain(
      '<main checkout>/.gaia/cli/gaia audit run --pr 12 --root "$PWD"'
    );
    expect(park).toContain(`commit ${HEAD.slice(0, 7)}.`);
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
      'What you can do'
    );
  });

  test('a park with more findings than an accept line can number offers no accept line and says why', () => {
    const effects = published({
      ...parked,
      stoppingFindings: Array.from({length: 100}, (_, index) =>
        finding({id: `review#${index + 1}`})
      ),
    });
    const comment = effects.files.get(`${FOLDER}/pr-comment.md`) ?? '';

    expect(comment).toContain('**Accepting is not available:**');
    expect(comment).not.toContain('audit-accept 12');
  });

  test('unattended: a park comment the reference scan flags is not handed to the park script, which still parks', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.options?.input?.startsWith('**The audit stopped') === true ?
          {exitCode: 1, stderr: '', stdout: 'line 3: [local path]\n'}
        : github(call),
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    const parkCall = parkArguments(effects);

    expect(parkCall).toContain('--no-comment');
    expect(parkCall).not.toContain('--body-file');
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
      'audit-accept 12 1: <why this is by design>'
    );
  });

  test('unattended: a park comment the scrub withheld is not handed to the park script, and the summary carries the block', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.options?.input?.startsWith('**The audit stopped') === true ?
          {exitCode: 2, stderr: 'cannot scan', stdout: ''}
        : github(call),
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    const parkCall = parkArguments(effects);

    expect(parkCall).toContain('--no-comment');
    expect(parkCall).not.toContain('--body-file');
    expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
      'park-comment-dropped'
    );
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
      'audit-accept 12 1: <why this is by design>'
    );
  });

  test('unattended: a withheld park comment deletes the earlier park comment', () => {
    const effects = fakeEffects({
      onRun: (call) => {
        if (call.options?.input?.startsWith('**The audit stopped') === true) {
          return {exitCode: 2, stderr: 'cannot scan', stdout: ''};
        }

        if (isGh(call, 'api', 'user')) return ok('someone\n');

        if (
          argvOf(call).some((argument) =>
            argument.includes(PARK_COMMENT_MARKER)
          )
        ) {
          return ok('4242\n');
        }

        return github(call);
      },
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    expect(effects.runs.map(argvOf)).toContainEqual([
      'gh',
      'api',
      '--method',
      'DELETE',
      'repos/o/r/issues/comments/4242',
    ]);
  });

  test('unattended: a withheld park comment is deleted even when the summary post then fails', () => {
    // The second post is the one that takes the park block back.
    const effects = failingSummaryPost(true, 2);

    expect(() =>
      publishVerdict(
        contextFor(effects),
        summary({...parked, isUnattended: true})
      )
    ).toThrow('offline');
    expect(isParkCommentDeleted(effects)).toBe(true);
  });

  test('attended: the earlier park comment stays when the summary post fails', () => {
    const effects = failingSummaryPost(false, 1);

    expect(() => publishVerdict(contextFor(effects), summary(parked))).toThrow(
      'offline'
    );
    expect(isParkCommentDeleted(effects)).toBe(false);
  });

  test('unattended: when no scan can run, the summary is withheld to its marker and no park comment is posted', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        isReferenceScan(call) ?
          {exitCode: 2, stderr: 'cannot scan', stdout: ''}
        : github(call),
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    expect(parkArguments(effects)).toContain('--no-comment');
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toBe(
      `${SUMMARY_MARKER}\n${UNCHECKED_TEXT_PLACEHOLDER}\n`
    );
  });

  test('unattended: a park comment its own scrub passed is posted, even when its stop reason was withheld', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        isReferenceScan(call) && call.options?.input === parked.reason ?
          {exitCode: 2, stderr: 'cannot scan', stdout: ''}
        : github(call),
    });

    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true, stoppingFindings: []})
    );

    expect(parkArguments(effects)).toContain('--body-file');
  });

  test('a merge-base park script without the comment flags is handed the detail alone', () => {
    const effects = fakeEffects({onRun: github});

    effects.files.set(
      '/machinery/.gaia/scripts/autonomy-park.sh',
      'usage: autonomy-park.sh --reason <code> [--detail <text>]\n'
    );
    publishVerdict(
      contextFor(effects),
      summary({...parked, isUnattended: true})
    );

    const parkCall = parkArguments(effects);

    expect(parkCall).toContain('--detail');
    expect(parkCall).not.toContain('--no-comment');
    expect(parkCall).not.toContain('--body-file');
    // That script's own comment has no accept line, so the summary carries them.
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
      'audit-accept 12 1: <why this is by design>'
    );
  });

  test('the unfixed diverted security findings go to the local security record, with their detail', () => {
    const effects = published({
      ...parked,
      findings: [
        finding({id: 'review#3', isSecurity: true, outcome: 'fixed'}),
        finding({id: 'review#4', isSecurity: true, outcome: 'recorded'}),
        finding({file: 'src/b.ts', id: 'review#5', outcome: 'recorded'}),
      ],
    });

    expect(
      JSON.parse(effects.files.get(`${RECORDS}/security-12.json`) ?? '{}')
    ).toEqual({
      findings: [
        {
          failureScenario: 'a null id crashes the reader',
          file: 'src/a.ts',
          id: 'review#4',
          line: 3,
          outcome: 'recorded',
          severity: 'Major',
          summary: 'the reader dereferences a null id',
        },
      ],
      head: HEAD,
      pr: 12,
      schema: 1,
    });
  });

  test('a park on anything but findings offers no accept and empties the stopping file', () => {
    const effects = published({
      reason: 'CI red: lint',
      verdict: 'parked',
    });

    expect(stoppingFile(effects).findings).toEqual([]);
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
      'It stopped before it could finish:\n\n> CI red: lint'
    );
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).not.toContain(
      'audit-accept'
    );
  });
});

const acceptContext = (effects: FakeEffects) => ({
  base: BASE,
  effects,
  mainRoot: '/main',
  pr: 12,
});

const seedAccepts = (
  effects: FakeEffects,
  head: string,
  numbers: readonly number[]
): void => {
  const stopping = numberStopping(parked.stoppingFindings);

  effects.files.set(
    `${RECORDS}/accept-${head}.json`,
    JSON.stringify({
      accepted: numbers.map((number) => ({
        at: '2026-12-08T00:00:00Z',
        finding: stopping[number - 1],
        reason: `reason ${number}`,
      })),
      head,
      pr: 12,
      schema: 1,
    })
  );
};

describe('accepts', () => {
  test('clear the parked head only once every stopping finding is accepted', () => {
    const effects = published(parked);

    seedAccepts(effects, HEAD, [2]);
    expect(acceptedPark(acceptContext(effects), HEAD)).toBeUndefined();

    seedAccepts(effects, HEAD, [2, 1]);
    expect(
      acceptedPark(acceptContext(effects), HEAD)?.map(({reason}) => reason)
    ).toEqual(['reason 1', 'reason 2']);
    expect(acceptedPark(acceptContext(effects), OTHER_HEAD)).toBeUndefined();
  });

  test('of every finding a requirement-conflict park stopped on clear nothing, so the whole flow runs again', () => {
    const effects = published({
      isConflictPark: true,
      reason: 'the Major finding review#1 conflicts with a stated requirement',
      stoppingFindings: [finding({challenger: 'requirement-conflict'})],
      verdict: 'parked',
    });

    const [conflict] = stoppingFile(effects).findings;

    effects.files.set(
      `${RECORDS}/accept-${HEAD}.json`,
      JSON.stringify({
        accepted: [
          {at: '2026-12-08T00:00:00Z', finding: conflict, reason: 'intended'},
        ],
        head: HEAD,
        pr: 12,
        schema: 1,
      })
    );

    expect(conflict).toBeDefined();
    expect(acceptedPark(acceptContext(effects), HEAD)).toBeUndefined();
  });

  test.each<[string, Partial<StoppingFinding>, boolean]>([
    ['the same id, file and summary', {}, true],
    ['the same number, file and summary, another id', {id: 'review#9'}, false],
    [
      'the same number, id and summary, another file',
      {file: 'src/z.ts'},
      false,
    ],
    [
      'the same number, id and file, another summary',
      {summary: 'the writer drops the last row'},
      false,
    ],
  ])(
    'an accept of a finding with %j clears the stopping finding only on a full match',
    (_case, differences, isCleared) => {
      const effects = fakeEffects();
      const stopping = numberStopping([finding({})]);

      effects.files.set(
        STOPPING,
        JSON.stringify({
          base: BASE,
          findings: stopping,
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );
      effects.files.set(
        `${RECORDS}/accept-${HEAD}.json`,
        JSON.stringify({
          accepted: [
            {
              at: '2026-12-08T00:00:00Z',
              finding: {...stopping[0], ...differences},
              reason: 'by design',
            },
          ],
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      expect(acceptedPark(acceptContext(effects), HEAD)).toEqual(
        isCleared ? [{finding: stopping[0], reason: 'by design'}] : undefined
      );
      expect(effects.runs).toEqual([]);
    }
  );

  // Each case is the finding as it stands now, against an accept of a Major.
  test.each<[string, Partial<Finding>, Partial<Finding>, boolean]>([
    ['src/a.ts, same summary, Major', {}, {}, true],
    ['src/a.ts, same summary, Minor', {}, {severity: 'Minor'}, true],
    ['src/a.ts, same summary, Critical', {}, {severity: 'Critical'}, false],
    ['src/z.ts, same summary, Major', {}, {file: 'src/z.ts'}, false],
    ['no file against src/a.ts, same id', {}, {file: ''}, false],
    [
      'src/a.ts against no file, same id',
      {file: ''},
      {file: 'src/a.ts'},
      false,
    ],
    [
      'src/a.ts, another summary, Major',
      {},
      {summary: 'the writer drops the last row'},
      false,
    ],
    ['no file, same summary, id review#1', {file: ''}, {}, true],
    ['no file, same summary, id review#9', {file: ''}, {id: 'review#9'}, false],
    [
      'no file, another summary, id review#1',
      {file: ''},
      {summary: 'the writer drops the last row'},
      false,
    ],
    [
      'no file, same summary, id review#1, Critical',
      {file: ''},
      {severity: 'Critical'},
      false,
    ],
  ])(
    'an accept settles only its own file and summary at no higher severity, and its id with no file: %s',
    (_case, accepted, now, isSettled) => {
      const effects = fakeEffects();
      const current = finding({...accepted, ...now});
      const accepts = numberStopping([finding(accepted)]).map((held) => ({
        finding: held,
        reason: 'by design',
      }));

      expect(isAcceptedFinding(accepts, current)).toBe(isSettled);

      // The park that stopped on the finding as it stands now agrees.
      effects.files.set(
        STOPPING,
        JSON.stringify({
          base: BASE,
          findings: numberStopping([current]),
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );
      effects.files.set(
        `${RECORDS}/accept-${HEAD}.json`,
        JSON.stringify({
          accepted: accepts.map((accept) => ({
            at: '2026-12-08T00:00:00Z',
            ...accept,
          })),
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      expect(acceptedPark(acceptContext(effects), HEAD) !== undefined).toBe(
        isSettled
      );
    }
  );

  test('on another head become rulings, never clearing it', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.command === 'find' ?
          ok(
            `${RECORDS}/accept-${HEAD}.json\n${RECORDS}/accept-${OTHER_HEAD}.json\n`
          )
        : undefined,
    });

    seedAccepts(effects, HEAD, [1]);
    seedAccepts(effects, OTHER_HEAD, [2]);

    expect(
      earlierAccepts(acceptContext(effects), OTHER_HEAD).map(
        ({reason}) => reason
      )
    ).toEqual(['reason 1']);
  });

  test('a partial accept on the parked head enters the rerun brief as a ruling', async () => {
    // An empty PR description and no captures, so no distiller call runs.
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined,
    });

    effects.files.set(
      STOPPING,
      JSON.stringify({
        base: BASE,
        findings: numberStopping(parked.stoppingFindings),
        head: HEAD,
        isEveryStageRun: true,
        pr: 12,
        schema: 1,
      })
    );
    seedAccepts(effects, HEAD, [2]);

    // The run stops at the review step, after the brief is written.
    await expect(
      auditFlow({
        call: () => {
          throw new Error('stop here');
        },
        effects,
        options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
        preflight: {
          auditFolder: FOLDER,
          base: 'b'.repeat(40),
          machineryRoot: '/machinery',
          preAuditHead: HEAD,
          runFolder: '/main/.gaia/local/runs/feat/x',
        },
        state: emptyAuditState(),
      } as unknown as Parameters<typeof auditFlow>[0])
    ).rejects.toThrow('cannot read the review-brief prompt');

    // The review reads the brief for a ruling alone, with no requirement.
    expect(effects.files.get(`${FOLDER}/brief.md`)).toContain(
      'Their reason: reason 2'
    );
  });

  test('a rerun from another merge base than the park reviewed from clears nothing and goes to review', async () => {
    // An empty PR description and no captures, so no distiller call runs.
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined,
    });

    // The stopping file as the park itself wrote it, reviewed from BASE.
    effects.files.set(STOPPING, published(parked).files.get(STOPPING) ?? '');
    seedAccepts(effects, HEAD, [1, 2]);

    const state = emptyAuditState();

    await expect(
      auditFlow({
        call: () => {
          throw new Error('stop here');
        },
        effects,
        options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
        preflight: {
          auditFolder: FOLDER,
          base: 'd'.repeat(40),
          machineryRoot: '/machinery',
          preAuditHead: HEAD,
          runFolder: '/main/.gaia/local/runs/feat/x',
        },
        state,
      } as unknown as Parameters<typeof auditFlow>[0])
    ).rejects.toThrow('cannot read the review-brief prompt');

    expect(state.accepted).toEqual(emptyAuditState().accepted);
  });

  test.each([
    ['the parked head', HEAD],
    ['an earlier head', OTHER_HEAD],
  ])(
    'a security accept on %s puts none of its location, summary or reason in the brief',
    async (_case, acceptHead) => {
      const stopping = numberStopping([
        finding({
          file: 'src/auth/session-token.ts',
          id: 'review#1',
          isSecurity: true,
          line: 41,
          severity: 'Critical',
          summary: 'the session token is compared without constant time',
        }),
        finding({id: 'review#2'}),
        // Never accepted, so the park is not settled and the brief is written.
        finding({file: 'src/c.ts', id: 'review#3', severity: 'Minor'}),
      ]);
      const securityReason = 'the gateway already rate limits token guesses';
      const accepts = JSON.stringify({
        accepted: [
          {
            at: '2026-12-08T00:00:00Z',
            finding: stopping[0],
            reason: securityReason,
          },
          {
            at: '2026-12-08T00:00:00Z',
            finding: stopping[1],
            reason: 'ids are never null here',
          },
        ],
        head: acceptHead,
        pr: 12,
        schema: 1,
      });
      // An empty PR description and no captures, so no distiller call runs.
      const effects = fakeEffects({
        onRun: (call) => {
          if (isGh(call, 'pr', 'view')) {
            return ok(JSON.stringify({body: '', closingIssuesReferences: []}));
          }

          return call.command === 'find' ?
              ok(`${RECORDS}/accept-${acceptHead}.json\n`)
            : undefined;
        },
      });

      effects.files.set(
        STOPPING,
        JSON.stringify({
          base: BASE,
          findings: stopping,
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );
      effects.files.set(`${RECORDS}/accept-${acceptHead}.json`, accepts);

      // The run stops at the review step, after the brief is written.
      await expect(
        auditFlow({
          call: () => {
            throw new Error('stop here');
          },
          effects,
          options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
          preflight: {
            auditFolder: FOLDER,
            base: BASE,
            machineryRoot: '/machinery',
            preAuditHead: HEAD,
            runFolder: '/main/.gaia/local/runs/feat/x',
          },
          state: emptyAuditState(),
        } as unknown as Parameters<typeof auditFlow>[0])
      ).rejects.toThrow('cannot read the review-brief prompt');

      const brief = effects.files.get(`${FOLDER}/brief.md`);

      // The other accept of the same file shows the accepts reached the brief.
      expect(brief).toContain('ids are never null here');
      expect(brief).not.toContain('src/auth/session-token.ts');
      expect(brief).not.toContain(
        'the session token is compared without constant time'
      );
      expect(brief).not.toContain(securityReason);
    }
  );

  // The hook that records an accept, the guard that keeps Claude from scheduling
  // the line, the libraries they load and the settings that register them: each
  // runs from the audited branch's own tree.
  test.each([
    '.claude/hooks/audit-loop-grant.sh',
    '.claude/hooks/block-scheduled-audit-line.sh',
    '.claude/hooks/lib/audit-park-accept.sh',
    '.claude/hooks/lib/jq-availability.sh',
    '.claude/settings.json',
    'apps/web/.claude/settings.json',
    '.gaia/scripts/audit-key-lib.sh',
    '.gaia/scripts/audit-loop-state-lib.sh',
    '.gaia/scripts/audit-triage-lib.sh',
    '.gaia/scripts/branch-authorship-lib.sh',
    '.gaia/scripts/branch-name-lib.sh',
    '.gaia/scripts/context-checkpoint-lib.sh',
    '.gaia/scripts/exclusive-lock-lib.sh',
    '.gaia/scripts/main-root-lib.sh',
  ])(
    'a pull request that changes %s has no accept clear its parked head or enter its brief',
    async (changed) => {
      const effects = fakeEffects({
        onRun: (call) => {
          if (isGh(call, 'pr', 'view')) {
            return ok(JSON.stringify({body: '', closingIssuesReferences: []}));
          }

          if (call.command === 'find') {
            return ok(`${RECORDS}/accept-${OTHER_HEAD}.json\n`);
          }

          // Git as it answers when the pull request changes this one file: a
          // diff limited to other paths comes back empty.
          const paths = call.args.slice(call.args.indexOf('--') + 1);
          const isSeen =
            call.args.includes('diff') &&
            (!call.args.includes('--') ||
              paths.some(
                (entry) => changed === entry || changed.startsWith(`${entry}/`)
              ));

          if (!isSeen) return undefined;

          // Only a quiet diff reports a change through its exit code.
          return call.args.includes('--quiet') ? fail('') : ok(`${changed}\n`);
        },
      });

      effects.files.set(STOPPING, published(parked).files.get(STOPPING) ?? '');
      // Every finding accepted on the parked head, and one on an earlier head.
      seedAccepts(effects, HEAD, [1, 2]);
      seedAccepts(effects, OTHER_HEAD, [1]);

      const state = emptyAuditState();

      // Reaching the review step is what shows the head was not cleared.
      await expect(
        auditFlow({
          call: () => {
            throw new Error('stop here');
          },
          effects,
          options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
          preflight: {
            auditFolder: FOLDER,
            base: BASE,
            machineryRoot: '/machinery',
            preAuditHead: HEAD,
            runFolder: '/main/.gaia/local/runs/feat/x',
          },
          state,
        } as unknown as Parameters<typeof auditFlow>[0])
      ).rejects.toThrow('cannot read the review');

      expect(state.accepted).toEqual(emptyAuditState().accepted);

      const brief = effects.files.get(`${FOLDER}/brief.md`);

      expect(brief).toBeDefined();
      expect(brief).not.toContain('reason 1');
      expect(brief).not.toContain('reason 2');
    }
  );

  test('a rerun that accepts every finding of a park that cut the audit short ends only after the PR review, the final gate and the later stages', async () => {
    const ran: string[] = [];
    const unchanged = {
      after: HEAD,
      before: HEAD,
      heldOut: [],
      isCommitted: false,
    };

    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    vi.spyOn(flowSteps, 'runPrReview').mockImplementation(async () => {
      ran.push('PR review');

      return [];
    });
    vi.spyOn(flowSteps, 'challengeFindings').mockResolvedValue();
    vi.spyOn(flowSteps, 'repairFinalGate').mockImplementation(async () => {
      ran.push('final gate');

      return unchanged;
    });
    vi.spyOn(flowSteps, 'runProseCheck').mockImplementation(async () => {
      ran.push('prose check');

      return undefined;
    });
    vi.spyOn(flowSteps, 'runOracles').mockImplementation(async () => {
      ran.push('oracles');

      return '';
    });
    vi.spyOn(flowSteps, 'runWorthiness').mockImplementation(async () => {
      ran.push('worthiness');
    });
    vi.spyOn(flowSteps, 'waitForCi').mockImplementation(async () => {
      ran.push('CI wait');

      return {kind: 'green'};
    });

    // An empty PR description and no captures, so no distiller call runs.
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined,
    });

    effects.files.set(
      STOPPING,
      published({...parked, isEveryStageRun: false}).files.get(STOPPING) ?? ''
    );
    seedAccepts(effects, HEAD, [1, 2]);

    // Resolving is what lets the driver publish clean.
    await auditFlow({
      call: () => {
        throw new Error('every model-calling stage is faked');
      },
      effects,
      options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
      preflight: {
        auditFolder: FOLDER,
        base: BASE,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state: emptyAuditState(),
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(ran).toEqual([
      'PR review',
      'final gate',
      'prose check',
      'oracles',
      'worthiness',
      'CI wait',
    ]);
    // The planner never runs here: its own reasons would name a record or
    // the path classes, not the accept.
    expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
      '"reason":"the stages an accepted park cut short","stage":"tier","tier":"full"'
    );
  });

  test('an accept recorded after preflight read it does not end the run', async () => {
    // An empty PR description and no captures, so no distiller call runs.
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined,
    });

    effects.files.set(STOPPING, published(parked).files.get(STOPPING) ?? '');
    seedAccepts(effects, HEAD, [1, 2]);

    const state = emptyAuditState();

    // The run goes on to the review brief rather than ending on the accept.
    await expect(
      auditFlow({
        call: () => {
          throw new Error('stop here');
        },
        effects,
        options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
        preflight: {
          auditFolder: FOLDER,
          base: 'b'.repeat(40),
          isEndedByAccept: false,
          machineryRoot: '/machinery',
          preAuditHead: HEAD,
          runFolder: '/main/.gaia/local/runs/feat/x',
        },
        state,
      } as unknown as Parameters<typeof auditFlow>[0])
    ).rejects.toThrow('cannot read the review-brief prompt');

    expect(state.accepted).toEqual(emptyAuditState().accepted);
  });

  test('a rerun on the accepted head publishes clean with no model call, the accepts in the record and the comment', async () => {
    const effects = published(parked);

    seedAccepts(effects, HEAD, [1, 2]);

    const state = emptyAuditState();

    await auditFlow({
      call: () => {
        throw new Error('no model call may run');
      },
      effects,
      options: {
        isSpecialist: false,
        mainRoot: '/main',
        pr: 12,
        root: '/main/.claude/worktrees/x',
      },
      preflight: {
        auditFolder: FOLDER,
        base: 'b'.repeat(40),
        isEndedByAccept: true,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(state.accepted).toHaveLength(2);

    const cleared = fakeEffects({onRun: github});

    publishVerdict(
      contextFor(cleared),
      summary({accepted: state.accepted, verdict: 'clean'})
    );

    expect(
      JSON.parse(
        cleared.files.get(`${RECORDS}/record-${HEAD}.json`) ?? '{}'
      ) as unknown
    ).toMatchObject({
      accepted: [
        {id: 'review#1', reason: 'reason 1'},
        {id: 'review#2', reason: 'reason 2'},
      ],
      verdict: 'clean',
    });

    const comment = cleared.files.get(`${FOLDER}/pr-comment.md`) ?? '';

    expect(comment).toContain(
      '- **Major** `src/a.ts:3` the reader dereferences a null id. Kept by decision\n'
    );
    expect(comment).toContain(
      'Kept by decision: a security finding (recorded locally, not shown).'
    );
    expect(comment).not.toContain('Run /gaia-residue');
    expect(comment).not.toContain('reason 1');
  });

  test('a rerun on the accepted head keeps the findings the parked run deferred', async () => {
    const effects = published(parked);
    const recordFile = `${RECORDS}/record-${HEAD}.json`;
    const record = JSON.parse(effects.files.get(recordFile) ?? '{}') as {
      findings?: unknown[];
    };

    effects.files.set(
      recordFile,
      JSON.stringify({
        ...record,
        findings: [
          ...(record.findings ?? []),
          {
            deferral: {by: 'driver', criterion: 5},
            file: 'src/a.ts',
            id: 'review#9',
            line: 3,
            outcome: 'deferred',
            severity: 'Minor',
            summary: 'a deferred nit',
          },
        ],
      })
    );
    seedAccepts(effects, HEAD, [1, 2]);

    const state = emptyAuditState();

    await auditFlow({
      call: () => {
        throw new Error('no model call may run');
      },
      effects,
      options: {
        isSpecialist: false,
        mainRoot: '/main',
        pr: 12,
        root: '/main/.claude/worktrees/x',
      },
      preflight: {
        auditFolder: FOLDER,
        base: 'b'.repeat(40),
        isEndedByAccept: true,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(state.findings).toMatchObject([
      {
        deferral: {criterion: 5},
        id: 'review#9',
        isAuthored: true,
        outcome: 'deferred',
      },
    ]);
  });

  test('a rerun on the accepted head lists the Minors the parked run recorded', async () => {
    const effects = published(parked);
    const recordFile = `${RECORDS}/record-${HEAD}.json`;
    const record = JSON.parse(effects.files.get(recordFile) ?? '{}') as {
      findings?: unknown[];
    };

    effects.files.set(
      recordFile,
      JSON.stringify({
        ...record,
        findings: [
          ...(record.findings ?? []),
          {
            file: 'src/b.ts',
            id: 'review#8',
            line: 7,
            outcome: 'recorded',
            severity: 'Minor',
            summary: 'a recorded nit',
          },
        ],
      })
    );
    seedAccepts(effects, HEAD, [1, 2]);

    const state = emptyAuditState();

    await auditFlow({
      call: () => {
        throw new Error('no model call may run');
      },
      effects,
      options: {
        isSpecialist: false,
        mainRoot: '/main',
        pr: 12,
        root: '/main/.claude/worktrees/x',
      },
      preflight: {
        auditFolder: FOLDER,
        base: 'b'.repeat(40),
        isEndedByAccept: true,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(state.findings).toMatchObject([
      {id: 'review#8', outcome: 'recorded'},
    ]);
    expect(state.leftovers).toMatchObject([
      {class: 'audit-recorded', line: 7, path: 'src/b.ts'},
    ]);
  });

  test.each([
    ['loop', 'loop'],
    ['default', 'none'],
  ] as const)(
    'a rerun on the accepted head of a %s park records route %s',
    async (parkedRoute, route) => {
      const effects = published(parked);
      const recordFile = `${RECORDS}/record-${HEAD}.json`;

      effects.files.set(
        recordFile,
        JSON.stringify({
          ...(JSON.parse(effects.files.get(recordFile) ?? '{}') as object),
          route: parkedRoute,
        })
      );
      seedAccepts(effects, HEAD, [1, 2]);

      const state = emptyAuditState();

      await auditFlow({
        call: () => {
          throw new Error('no model call may run');
        },
        effects,
        options: {
          isSpecialist: false,
          mainRoot: '/main',
          pr: 12,
          root: '/main/.claude/worktrees/x',
        },
        preflight: {
          auditFolder: FOLDER,
          base: BASE,
          isEndedByAccept: true,
          machineryRoot: '/machinery',
          preAuditHead: HEAD,
          runFolder: '/main/.gaia/local/runs/feat/x',
        },
        state,
      } as unknown as Parameters<typeof auditFlow>[0]);

      expect(state.route).toBe(route);
    }
  );

  test('a rerun on the accepted head keeps a recorded Minor a person accepted', async () => {
    const effects = published(parked);
    const recordFile = `${RECORDS}/record-${HEAD}.json`;
    const record = JSON.parse(effects.files.get(recordFile) ?? '{}') as {
      findings?: unknown[];
    };
    const recorded = {
      file: 'src/b.ts',
      id: 'review#8',
      severity: 'Minor',
      summary: 'a recorded nit',
    } as const;

    effects.files.set(
      recordFile,
      JSON.stringify({
        ...record,
        findings: [
          ...(record.findings ?? []),
          {...recorded, line: 7, outcome: 'recorded'},
        ],
      })
    );
    effects.files.set(
      `${RECORDS}/accept-${HEAD}.json`,
      JSON.stringify({
        accepted: [
          ...numberStopping(parked.stoppingFindings),
          {...recorded, isSecurity: false, number: 3},
        ].map((accepted, index) => ({
          at: '2026-12-08T00:00:00Z',
          finding: accepted,
          reason: `reason ${index + 1}`,
        })),
        head: HEAD,
        pr: 12,
        schema: 1,
      })
    );

    const state = emptyAuditState();

    await auditFlow({
      call: () => {
        throw new Error('no model call may run');
      },
      effects,
      options: {
        isSpecialist: false,
        mainRoot: '/main',
        pr: 12,
        root: '/main/.claude/worktrees/x',
      },
      preflight: {
        auditFolder: FOLDER,
        base: 'b'.repeat(40),
        isEndedByAccept: true,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(state.leftovers).toMatchObject([
      {path: 'src/b.ts', tag: REASON_TAGS.kept},
    ]);
  });

  test('a rerun on the accepted head does not keep a recorded Minor an earlier head accepted as a requirement conflict', async () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.command === 'find' ?
          ok(
            `${RECORDS}/accept-${HEAD}.json\n${RECORDS}/accept-${OTHER_HEAD}.json\n`
          )
        : github(call),
    });

    publishVerdict(contextFor(effects), summary(parked));

    const recordFile = `${RECORDS}/record-${HEAD}.json`;
    const record = JSON.parse(effects.files.get(recordFile) ?? '{}') as {
      findings?: unknown[];
    };
    const recorded = {
      file: 'src/b.ts',
      id: 'review#8',
      severity: 'Minor',
      summary: 'a recorded nit',
    } as const;

    effects.files.set(
      recordFile,
      JSON.stringify({
        ...record,
        findings: [
          ...(record.findings ?? []),
          {...recorded, line: 7, outcome: 'recorded'},
        ],
      })
    );
    seedAccepts(effects, HEAD, [1, 2]);
    effects.files.set(
      `${RECORDS}/accept-${OTHER_HEAD}.json`,
      JSON.stringify({
        accepted: [
          {
            at: '2026-12-07T00:00:00Z',
            finding: {
              ...recorded,
              isConflict: true,
              isSecurity: false,
              line: 7,
              number: 1,
            },
            reason: 'the brief asks for it',
          },
        ],
        head: OTHER_HEAD,
        pr: 12,
        schema: 1,
      })
    );

    const state = emptyAuditState();

    await auditFlow({
      call: () => {
        throw new Error('no model call may run');
      },
      effects,
      options: {
        isSpecialist: false,
        mainRoot: '/main',
        pr: 12,
        root: '/main/.claude/worktrees/x',
      },
      preflight: {
        auditFolder: FOLDER,
        base: 'b'.repeat(40),
        isEndedByAccept: true,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(state.leftovers).toMatchObject([{path: 'src/b.ts'}]);
    expect(state.leftovers[0]?.tag).not.toBe(REASON_TAGS.kept);
  });

  test('a rerun on the accepted head drops a deferred finding a person accepted', async () => {
    const effects = published(parked);
    const recordFile = `${RECORDS}/record-${HEAD}.json`;
    const record = JSON.parse(effects.files.get(recordFile) ?? '{}') as {
      findings?: unknown[];
    };
    const deferred = {
      file: 'src/a.ts',
      id: 'review#9',
      severity: 'Minor',
      summary: 'a deferred nit',
    } as const;

    effects.files.set(
      recordFile,
      JSON.stringify({
        ...record,
        findings: [
          ...(record.findings ?? []),
          {
            ...deferred,
            deferral: {by: 'driver', criterion: 5},
            line: 3,
            outcome: 'deferred',
          },
        ],
      })
    );
    effects.files.set(
      `${RECORDS}/accept-${HEAD}.json`,
      JSON.stringify({
        accepted: [
          ...numberStopping(parked.stoppingFindings),
          {...deferred, isSecurity: false, number: 3},
        ].map((accepted, index) => ({
          at: '2026-12-08T00:00:00Z',
          finding: accepted,
          reason: `reason ${index + 1}`,
        })),
        head: HEAD,
        pr: 12,
        schema: 1,
      })
    );

    const state = emptyAuditState();

    await auditFlow({
      call: () => {
        throw new Error('no model call may run');
      },
      effects,
      options: {
        isSpecialist: false,
        mainRoot: '/main',
        pr: 12,
        root: '/main/.claude/worktrees/x',
      },
      preflight: {
        auditFolder: FOLDER,
        base: 'b'.repeat(40),
        isEndedByAccept: true,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(state.accepted).toHaveLength(3);
    expect(state.findings).toEqual([]);
  });
});

describe('the accepts a rerun lists as kept', () => {
  const RECORD = `${RECORDS}/record-${HEAD}.json`;

  // Both heads' accept files, listed as the record directory holds them; git
  // answers each diff with `diffExit`.
  const twoHeads = (diffExit: number): FakeEffects =>
    fakeEffects({
      onRun: (call) => {
        if (call.command === 'find') {
          return ok(
            `${RECORDS}/accept-${HEAD}.json\n${RECORDS}/accept-${OTHER_HEAD}.json\n`
          );
        }

        if (call.args.includes('diff') && call.args.includes('--quiet')) {
          return diffExit === 0 ? ok('') : fail('', diffExit);
        }

        return github(call);
      },
    });

  const otherHeadAccept = (effects: FakeEffects): void => {
    effects.files.set(
      `${RECORDS}/accept-${OTHER_HEAD}.json`,
      JSON.stringify({
        accepted: [
          {
            at: '2026-12-07T00:00:00Z',
            finding: {
              file: 'src/c.ts',
              id: 'review#7',
              isSecurity: false,
              line: 2,
              number: 1,
              severity: 'Major',
              summary: 'A queue can drop a job.',
            },
            reason: 'by design',
          },
        ],
        head: OTHER_HEAD,
        pr: 12,
        schema: 1,
      })
    );
  };

  const withRecordedFindings = (
    effects: FakeEffects,
    added: readonly object[]
  ): void => {
    const record = JSON.parse(effects.files.get(RECORD) ?? '{}') as {
      findings?: unknown[];
    };

    effects.files.set(
      RECORD,
      JSON.stringify({
        ...record,
        findings: [...(record.findings ?? []), ...added],
      })
    );
  };

  test('an accept carries the failure scenario its head’s record gave the finding', () => {
    const effects = twoHeads(0);

    publishVerdict(contextFor(effects), summary(parked));
    withRecordedFindings(effects, [
      {
        failure_scenario: 'Two writers corrupt the ledger.',
        file: 'src/a.ts',
        id: 'review#2',
        line: 3,
        outcome: 'scope-exceeded',
        severity: 'Major',
        summary: 'a null id crashes the reader',
      },
    ]);
    seedAccepts(effects, HEAD, [2]);

    expect(readAccepts(acceptContext(effects), HEAD)[0]?.impact).toBe(
      'Two writers corrupt the ledger.'
    );
  });

  test.each([
    ['unchanged', 0, undefined],
    ['changed', 1, true],
  ] as const)(
    'an earlier head’s accept whose cited file is %s since that head is marked so',
    (_state, diffExit, isLocationChanged) => {
      const effects = twoHeads(diffExit);

      otherHeadAccept(effects);

      expect(
        earlierAccepts(acceptContext(effects), HEAD)[0]?.isLocationChanged
      ).toBe(isLocationChanged);
    }
  );

  test('a rerun a person’s accepts end carries every head’s accepts and keeps a carried polish Minor as polish', async () => {
    const effects = twoHeads(0);

    publishVerdict(contextFor(effects), summary(parked));
    withRecordedFindings(effects, [
      {
        file: 'src/b.ts',
        id: 'review#8',
        line: 7,
        outcome: 'polish',
        severity: 'Minor',
        summary: 'a polish nit',
      },
    ]);
    seedAccepts(effects, HEAD, [1, 2]);
    otherHeadAccept(effects);

    const state = emptyAuditState();

    await auditFlow({
      call: () => {
        throw new Error('no model call may run');
      },
      effects,
      options: {
        isSpecialist: false,
        mainRoot: '/main',
        pr: 12,
        root: '/main/.claude/worktrees/x',
      },
      preflight: {
        auditFolder: FOLDER,
        base: BASE,
        isEndedByAccept: true,
        machineryRoot: '/machinery',
        preAuditHead: HEAD,
        runFolder: '/main/.gaia/local/runs/feat/x',
      },
      state,
    } as unknown as Parameters<typeof auditFlow>[0]);

    expect(state.headAccepts).toEqual(state.accepted);
    expect(
      state.everyAccept?.map((accept) => accept.finding.summary)
    ).toContain('A queue can drop a job.');
    expect(state.leftovers).toMatchObject([
      {class: 'audit-polish', path: 'src/b.ts'},
    ]);
  });
});
