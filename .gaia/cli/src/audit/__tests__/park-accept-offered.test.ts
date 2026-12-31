import {describe, expect, test} from 'vitest';
import path from 'node:path';
import {auditFlow} from '../audit-flow.js';
import {AuditStop} from '../audit-stop.js';
import {runAudit} from '../index.js';
import type {Finding} from '../state.js';
import {ok} from './fake-effects.js';
import {
  captureOutput,
  eventsOf,
  HEAD,
  isCheckRunsRead,
  isGh,
  OPTIONS,
  passingEffects,
  RECORD,
  recordOf,
} from './index-harness.js';

captureOutput();

const standingFinding = (
  id: string,
  severity: Finding['severity'],
  outcome: Finding['outcome']
): Finding => ({
  category: 'defect',
  failureScenario: 'a null id crashes the reader',
  file: `src/${id}.ts`,
  id,
  isSecurity: false,
  notes: [],
  outcome,
  severity,
  source: 'review',
  summary: `${id} dereferences a null id`,
});

describe('a park that stopped on findings', () => {
  // Listed, so no accept is asked for it.
  const listed = 'broken-minor';
  const named = standingFinding('named', 'Critical', 'protected');
  const unnamed = [
    standingFinding('open-critical', 'Critical', 'open'),
    standingFinding('open-major', 'Major', 'open'),
    standingFinding('protected-major', 'Major', 'protected'),
    {
      ...standingFinding(listed, 'Minor', 'recorded'),
      admittedAs: 'fix-break' as const,
    },
  ];
  const everyId = [named, ...unnamed]
    .map(({id}) => id)
    .filter((id) => id !== listed);

  test.each<[string, string[], number, string]>([
    ['only the finding the stop named', [named.id], 1, 'parked'],
    [
      'all but one Major',
      everyId.filter((id) => id !== 'protected-major'),
      1,
      'parked',
    ],
    ['every standing finding', everyId, 0, 'clean'],
  ])(
    'offers every standing Critical or Major, no Minor its own fix broke, and a rerun after accepting %s ends accordingly',
    async (_accepted, acceptedIds, exitCode, verdict) => {
      const effects = passingEffects();
      const records = path.dirname(RECORD);

      await runAudit(effects, OPTIONS, async (session) => {
        session.state.findings.push(...structuredClone([named, ...unnamed]));
        // As `settleLeftovers` parks, after the last stage.
        session.state.isEveryStageRun = true;

        throw new AuditStop(
          'parked',
          'a protected Critical',
          session.state.findings.slice(0, 1)
        );
      });

      const {findings} = JSON.parse(
        effects.files.get(`${records}/stopping-12.json`) ?? '{}'
      ) as {findings: {id: string}[]};

      expect(findings.map(({id}) => id)).toHaveLength(everyId.length);
      expect(findings.map(({id}) => id)).toEqual(
        expect.arrayContaining(everyId)
      );

      effects.files.set(
        `${records}/accept-${HEAD}.json`,
        JSON.stringify({
          accepted: findings
            .filter(({id}) => acceptedIds.includes(id))
            .map((finding) => ({
              at: '2026-12-08T00:00:00Z',
              finding,
              reason: 'by design',
            })),
          head: HEAD,
          pr: 12,
          schema: 1,
        })
      );

      // A head the accepts do not clear goes on to a model call.
      await expect(
        runAudit(effects, OPTIONS, async (session) =>
          auditFlow({
            ...session,
            call: () => {
              throw new Error('the head was not cleared');
            },
          })
        )
      ).resolves.toBe(exitCode);
      expect(recordOf(effects).verdict).toBe(verdict);
    }
  );

  // After a park with `isEveryStageRun` set. `test` is the required check: with no
  // run on the head, preflight lets the start through only because it saw no
  // accept to end it. A run that audits again stops at the brief, whose prompt
  // this world does not hold.
  test.each<
    [
      string,
      'after' | 'before',
      'passed' | 'unstarted',
      number,
      string,
      string,
      string,
    ]
  >([
    ['before preflight, check passed', 'before', 'passed', 0, 'clean', '', ''],
    [
      'after preflight, check passed',
      'after',
      'passed',
      1,
      'parked',
      'driver error: Error, details recorded locally',
      'cannot read the review-brief prompt',
    ],
    [
      'after preflight, check unstarted',
      'after',
      'unstarted',
      1,
      'parked',
      'driver error: Error, details recorded locally',
      'cannot read the review-brief prompt',
    ],
  ])(
    'an accept ends the run only if preflight saw it: recorded %s',
    async (_title, recordedAt, check, exitCode, verdict, reason, detail) => {
      const effects = passingEffects((call) => {
        if (call.command === 'git' && call.args.includes('merge-base')) {
          return ok(`${'b'.repeat(40)}\n`);
        }

        // The brief's read of an empty PR description, so no distiller runs.
        if (
          isGh(call, 'pr', 'view') &&
          call.args.some((arg) => arg.includes('closingIssuesReferences'))
        ) {
          return ok(JSON.stringify({body: '', closingIssuesReferences: []}));
        }

        return check === 'unstarted' && isCheckRunsRead(call) ?
            ok('')
          : undefined;
      });
      const records = path.dirname(RECORD);
      const stopping = {
        file: 'src/a.ts',
        id: 'review#1',
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'a null id crashes the reader',
      };

      const recordAcceptWhen = (point: 'after' | 'before'): void => {
        if (point !== recordedAt) return;

        effects.files.set(
          `${records}/accept-${HEAD}.json`,
          JSON.stringify({
            accepted: [
              {
                at: '2026-12-08T00:00:00Z',
                finding: stopping,
                reason: 'by design',
              },
            ],
            head: HEAD,
            pr: 12,
            schema: 1,
          })
        );
      };

      effects.files.set(
        `${records}/stopping-12.json`,
        JSON.stringify({
          base: 'b'.repeat(40),
          findings: [stopping],
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );

      recordAcceptWhen('before');

      await expect(
        runAudit(effects, OPTIONS, async (session) => {
          recordAcceptWhen('after');

          await auditFlow(session);
        })
      ).resolves.toBe(exitCode);
      expect(recordOf(effects).verdict).toBe(verdict);
      expect(recordOf(effects).reason).toContain(reason);
      expect(eventsOf(effects)).toContain(detail);
    }
  );
});
