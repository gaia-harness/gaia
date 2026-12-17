/** What a rerun that a person's accepts end carries from the parked run's record. */
import {describe, expect, test} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {renderComment} from '../comment.js';
import {REASON_TAGS} from '../reason-tags.js';
import type {RecordFinding} from '../record.js';
import type {AuditState} from '../state.js';
import {emptyAuditState, PR_BODY_FILE} from '../state.js';
import {summary} from './comment-fixtures.js';
import {
  BASE,
  parked,
  published,
  RECORDS,
  seedAccepts,
} from './park-accept-world.js';
import {FOLDER, HEAD} from './publish-world.js';

// The record of a park that ran every stage, with `findings` added, and the
// rerun that accepting the whole park ends.
const rerunOnAccepts = async (
  findings: readonly RecordFinding[],
  route = 'default'
): Promise<AuditState> => {
  const effects = published(parked);
  const recordFile = `${RECORDS}/record-${HEAD}.json`;
  const record = JSON.parse(effects.files.get(recordFile) ?? '{}') as {
    findings?: unknown[];
  };

  effects.files.set(
    recordFile,
    JSON.stringify({
      ...record,
      findings: [...(record.findings ?? []), ...findings],
      route,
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

  return state;
};

const SIBLING: RecordFinding = {
  file: 'src/other.ts',
  id: 'review#8',
  line: 7,
  outcome: 'recorded',
  severity: 'Major',
  sibling: true,
  summary: 'the twin reader dereferences a null id',
};

describe('a rerun on the accepted head', () => {
  test.each([
    ['recorded', 'default'],
    ['polish', 'default'],
    ['recorded', 'loop'],
  ] as const)(
    'lists a Major the parked run left %s, after a %s park',
    async (outcome, route) => {
      const state = await rerunOnAccepts([{...SIBLING, outcome}], route);

      expect(state.findings).toMatchObject([{id: 'review#8', outcome}]);
      expect(state.leftovers).toMatchObject([
        {class: `audit-${outcome}`, path: 'src/other.ts', severity: 'Major'},
      ]);
    }
  );

  test('lists a recorded Major the person accepted only as their accept', async () => {
    const [accepted] = parked.stoppingFindings;
    const state = await rerunOnAccepts([
      {
        ...SIBLING,
        file: accepted.file,
        severity: accepted.severity,
        summary: accepted.summary,
      },
    ]);

    expect(state.leftovers).toEqual([]);
  });

  test('keeps the parked run’s findings on the pull request’s description', async () => {
    const state = await rerunOnAccepts([
      {
        ...SIBLING,
        file: PR_BODY_FILE,
        summary: 'The body claims a compatible migration.',
      },
    ]);

    expect(state.findings).toMatchObject([
      {file: PR_BODY_FILE, id: 'review#8', outcome: 'recorded'},
    ]);
    expect(state.leftovers).toEqual([]);
  });

  test('keeps the requirement question of a disputed Minor in its row', async () => {
    const {findings, leftovers} = await rerunOnAccepts([
      {
        ...SIBLING,
        notes: ['dispute: the rows are read; brief: BRIEF-SILENT'],
        question: 'may old records be dropped?',
        severity: 'Minor',
      },
    ]);

    expect(leftovers).toMatchObject([
      {question: 'may old records be dropped?', tag: REASON_TAGS.outOfScope},
    ]);
    expect(
      renderComment(summary({findings, leftovers, verdict: 'clean'}))
    ).toContain('Unsettled: may old records be dropped?');
  });
});
