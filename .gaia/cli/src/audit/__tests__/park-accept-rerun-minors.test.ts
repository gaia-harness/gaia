import {describe, expect, test} from 'vitest';
import {numberStopping} from '../accept.js';
import {auditFlow} from '../audit-flow.js';
import {publishVerdict} from '../publish.js';
import {REASON_TAGS} from '../reason-tags.js';
import {emptyAuditState} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import {
  github,
  OTHER_HEAD,
  parked,
  published,
  RECORDS,
  seedAccepts,
} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, summary} from './publish-world.js';

describe('accepts', () => {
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
