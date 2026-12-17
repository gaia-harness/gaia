import {describe, expect, test} from 'vitest';
import {settlingAccepts} from '../accept-settle.js';
import {earlierAccepts, readAccepts} from '../accept.js';
import {auditFlow} from '../audit-flow.js';
import {publishVerdict} from '../publish.js';
import {emptyAuditState} from '../state.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {
  acceptContext,
  BASE,
  github,
  OTHER_HEAD,
  parked,
  RECORDS,
  seedAccepts,
  stoppingFile,
} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, summary} from './publish-world.js';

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
        summary: parked.stoppingFindings[0].summary,
      },
    ]);
    seedAccepts(effects, HEAD, [2]);

    expect(readAccepts(acceptContext(effects), HEAD)[0]?.impact).toBe(
      'Two writers corrupt the ledger.'
    );
  });

  test('an accept keeps its failure scenario after a rerun at its head replaced the record', () => {
    const effects = twoHeads(0);
    const [stopped] = parked.stoppingFindings;

    publishVerdict(
      contextFor(effects),
      summary({
        ...parked,
        stoppingFindings: [
          {...stopped, failureScenario: 'Two writers corrupt the ledger.'},
        ],
      })
    );

    // The accept hook copies the stopping finding as the park wrote it.
    const [copied] = stoppingFile(effects).findings;

    effects.files.set(
      `${RECORDS}/accept-${HEAD}.json`,
      JSON.stringify({
        accepted: [
          {at: '2026-12-08T00:00:00Z', finding: copied, reason: 'by design'},
        ],
        head: HEAD,
        pr: 12,
        schema: 1,
      })
    );
    effects.files.delete(RECORD);

    expect(readAccepts(acceptContext(effects), HEAD)[0]?.impact).toBe(
      'Two writers corrupt the ledger.'
    );
  });

  test('only a non-security stopping finding holds its impact', () => {
    const effects = twoHeads(0);

    publishVerdict(contextFor(effects), summary(parked));

    expect(
      stoppingFile(effects).findings.map(({impact, isSecurity}) => ({
        hasImpact: impact !== undefined,
        isSecurity,
      }))
    ).toEqual([
      {hasImpact: false, isSecurity: true},
      {hasImpact: true, isSecurity: false},
    ]);
  });

  test('an accept takes no failure scenario from another finding that shares its id', () => {
    const effects = twoHeads(0);

    publishVerdict(contextFor(effects), summary(parked));
    withRecordedFindings(effects, [
      {
        failure_scenario: 'A later run’s finding under a reused id.',
        file: 'src/a.ts',
        id: 'review#2',
        line: 9,
        outcome: 'scope-exceeded',
        severity: 'Major',
        summary: 'another defect entirely',
      },
    ]);
    seedAccepts(effects, HEAD, [2]);

    expect(
      readAccepts(acceptContext(effects), HEAD)[0]?.impact
    ).toBeUndefined();
  });

  test('an earlier head’s accept still settles after its cited file changed', () => {
    const effects = twoHeads(1);

    otherHeadAccept(effects);

    expect(
      settlingAccepts({
        everyAccept: earlierAccepts(acceptContext(effects), HEAD),
        headAccepts: [],
      }).map((accept) => accept.finding.summary)
    ).toEqual(['A queue can drop a job.']);
  });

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
