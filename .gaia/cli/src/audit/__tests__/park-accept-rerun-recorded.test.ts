import {describe, expect, test} from 'vitest';
import {auditFlow} from '../audit-flow.js';
import {emptyAuditState} from '../state.js';
import {
  BASE,
  parked,
  published,
  RECORDS,
  seedAccepts,
} from './park-accept-world.js';
import {FOLDER, HEAD} from './publish-world.js';

describe('accepts', () => {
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
});
