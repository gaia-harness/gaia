import {describe, expect, test} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {publishVerdict} from '../publish.js';
import {emptyAuditState} from '../state.js';
import {
  BASE,
  finding,
  parked,
  published,
  RECORDS,
  seedAccepts,
} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, summary} from './publish-world.js';

const proseUnchecked = {
  class: 'audit-prose-unchecked',
  line: 0,
  path: '-',
  summary: 'the prose check timed out',
};

// The parked run's own leftovers: one no finding raised, and one a recorded
// Minor raised, which the rerun rebuilds from the record's findings.
const parkedWithLeftovers = {
  ...parked,
  findings: [
    finding({
      file: 'src/b.ts',
      id: 'review#8',
      line: 7,
      outcome: 'recorded',
      severity: 'Minor',
      summary: 'a recorded nit',
    }),
  ],
  leftovers: [
    proseUnchecked,
    {
      class: 'audit-recorded',
      line: 7,
      path: 'src/b.ts',
      severity: 'Minor',
      summary: 'a recorded nit',
    },
  ],
};

describe('accepts', () => {
  test('a clean rerun on accepts keeps the parked run leftovers no finding raised', async () => {
    const effects = published(parkedWithLeftovers);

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

    expect(
      state.leftovers.filter((entry) => entry.path === 'src/b.ts')
    ).toHaveLength(1);

    publishVerdict(
      contextFor(effects),
      summary({
        accepted: state.accepted,
        findings: state.findings,
        isEveryStageRun: true,
        leftovers: state.leftovers,
        verdict: 'clean',
      })
    );

    const comment = effects.files.get(`${FOLDER}/pr-comment.md`) ?? '';
    const record = JSON.parse(
      effects.files.get(`${RECORDS}/record-${HEAD}.json`) ?? '{}'
    ) as {leftovers?: unknown[]; verdict?: string};

    expect(record.verdict).toBe('clean');
    expect(comment).toContain('audit-prose-unchecked');
    expect(comment).toContain('the prose check timed out');
    // A retry of this rerun reads the same leftover back from its own record.
    expect(record.leftovers).toEqual([proseUnchecked]);
  });
});
