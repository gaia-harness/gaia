/**
 * How a run handles a finding marked security only by a security finding's
 * words, against one its own flag or its file marks.
 */
import {describe, expect, test} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {SECURITY_QUESTION_NOTE} from '../comment-attention.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {settleConflicts} from '../judge.js';
import {settleLeftovers} from '../leftover-settle.js';
import {publishVerdict} from '../publish.js';
import {emptyAuditState} from '../state.js';
import type {AuditState, Finding} from '../state.js';
import {publishedRecord, RECORD} from './accept-heads-world.js';
import type {FakeEffects} from './fake-effects.js';
import {BASE, parked, published, seedAccepts} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, summary} from './publish-world.js';
import {
  context,
  flagged,
  plain,
  SECURITY_RECORD,
  WORDS,
} from './security-words-fixtures.js';

const isAuthored = (entry: Finding): boolean => entry.id === 'review#1';

// The three ways a finding is marked security. Only the first is handled like
// any other finding.
const MARKS: [string, boolean, Partial<Finding>][] = [
  ['only by its words', true, {}],
  ['by its file', false, {file: 'src/flagged.ts'}],
  ['by its own flag', false, {isFlaggedSecurity: true}],
];

describe('a Minor marked security only by repeating a finding’s words', () => {
  test.each<[string, Finding['outcome']]>([
    ['is deferred in the full loop like any other', 'open'],
    ['stays deferred when the words were raised after it was', 'deferred'],
  ])('%s, counted and kept in the local record', (_name, outcome) => {
    const run = context();
    const minor = plain({outcome});

    run.loop = {
      isAuthored,
      isUnacceptedAuthored: isAuthored,
      lastRoundFindings: new Set(),
    };
    run.state.findings = [flagged({outcome: 'fixed'}), minor];
    settleLeftovers(run);

    expect(minor).toMatchObject({isSecurity: true, outcome: 'deferred'});

    const {files} = publishedRecord({findings: run.state.findings});
    const comment = files.get(`${FOLDER}/pr-comment.md`);

    expect(files.get(SECURITY_RECORD)).toContain(WORDS);
    expect(comment).not.toContain('unsigned name');
    expect(comment).toContain('Diverted security findings: 2, 1 not fixed');
    expect(comment).not.toContain(NO_RESIDUALS);
  });
});

// What the run that a person's accepts end holds, over the park in `effects`.
const rerunState = async (effects: FakeEffects): Promise<AuditState> => {
  const state = emptyAuditState();

  seedAccepts(effects, HEAD, [1, 2]);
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

  return state;
};

describe('a Minor a park deferred and withheld', () => {
  const park = {
    isEveryStageRun: true,
    stoppingFindings: parked.stoppingFindings,
    verdict: 'parked',
  } as const;
  const deferred = plain({
    deferral: {by: 'driver', criterion: 5, reason: 'too late'},
    outcome: 'deferred',
  });

  test('is still counted by the run a person’s accepts end, and by its retry', async () => {
    const effects = published({
      ...park,
      findings: [flagged({outcome: 'fixed'}), deferred],
    });

    expect(effects.files.get(RECORD)).not.toContain('unsigned name');

    // The second pass is a retry, which reads the record the first one wrote.
    for (const verdict of ['parked', 'clean'] as const) {
      const state = await rerunState(effects);

      publishVerdict(
        contextFor(effects),
        summary({...state, ...park, verdict})
      );

      const comment = effects.files.get(`${FOLDER}/pr-comment.md`);

      expect(comment).toContain('Diverted security findings: 1, 1 not fixed');
      expect(comment).toContain('<!-- gaia-audit-diverted: 1 -->');
      expect(comment).not.toContain(NO_RESIDUALS);
    }
  });

  test('is still counted when an interrupted run replaced the park’s record', async () => {
    const effects = published({
      ...park,
      findings: [flagged({outcome: 'fixed'}), deferred],
    });

    publishVerdict(contextFor(effects), summary({verdict: 'interrupted'}));

    const {withheldDeferred} = await rerunState(effects);

    expect(withheldDeferred).toBe(1);
  });
});

describe('a requirement conflict the judge settled on a finding marked security', () => {
  test.each(MARKS)(
    '%s, is left out of what is unfixed: %s',
    (_name, isSettled, overrides) => {
      const {files} = publishedRecord({
        findings: [
          flagged({outcome: 'fixed'}),
          plain({
            challenger: 'requirement-conflict',
            isPrecedenceSettled: true,
            isSecurity: true,
            outcome: 'disputed',
            question: 'Which requirement comes first?',
            severity: 'Major',
            ...overrides,
          }),
        ],
      });
      const comment = files.get(`${FOLDER}/pr-comment.md`) ?? '';

      expect(comment).toContain('Diverted security findings: 2');
      expect(comment.includes('1 not fixed')).toBe(!isSettled);
      expect(comment.includes(SECURITY_QUESTION_NOTE)).toBe(!isSettled);
      expect(files.get(SECURITY_RECORD)?.includes(WORDS)).toBe(!isSettled);
    }
  );
});

describe('a requirement conflict on a finding marked security', () => {
  test.each(MARKS)('%s, is ruled on: %s', async (_name, isRuled, overrides) => {
    const run = context();
    const conflict = plain({
      challenger: 'requirement-conflict',
      isSecurity: true,
      outcome: 'open',
      severity: 'Major',
      ...overrides,
    });

    run.state.findings = [flagged(), conflict];

    const parking = await settleConflicts(run, [conflict], {
      judge: async () =>
        ({
          approach: '',
          decision: 'refute',
          evidence: 'R1 comes first.',
          reasoning: 'R1 comes first.',
        }) as never,
    });

    expect(parking).toEqual(isRuled ? [] : [conflict]);
  });
});
