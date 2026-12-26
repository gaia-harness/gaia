import {describe, expect, test, vi} from 'vitest';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import {fail, ok} from './fake-effects.js';
import {
  bashScript,
  captureOutput,
  HEAD,
  isCheckRunsRead,
  OPTIONS,
  output,
  passingEffects,
  RECORD,
} from './index-harness.js';

captureOutput();

describe('runAudit', () => {
  test.each<[string, string]>([
    ['no run', ''],
    ['a red run', 'failure'],
    ['a running run', 'running'],
  ])(
    'refuses an accepted park whose head has %s of a required check',
    async (_title, conclusion) => {
      const effects = passingEffects((call) => {
        if (call.command === 'git' && call.args.includes('merge-base')) {
          return ok(`${'b'.repeat(40)}\n`);
        }

        if (!isCheckRunsRead(call)) return undefined;

        return ok(
          conclusion === '' ? '' : (
            JSON.stringify({
              id: 1,
              name: 'test',
              state: conclusion === 'running' ? null : conclusion,
              url: '',
            })
          )
        );
      });
      const stopping = {
        file: 'src/a.ts',
        id: 'review#1',
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'a null id crashes the reader',
      };
      const records = '/main/.gaia/local/protected/audit';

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

      await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(2);
      expect(output.stderr).toContain('required check test');
    }
  );

  // `test` passes in every case, so only the second required check can refuse.
  test.each<[string, null | string | undefined]>([
    ['no run', undefined],
    ['a red run', 'failure'],
    ['a cancelled run', 'cancelled'],
    ['a running run', null],
  ])(
    'refuses an accepted park whose head passes one required check and has %s of another',
    async (_title, lintConclusion) => {
      const effects = passingEffects((call) => {
        if (call.command === 'git' && call.args.includes('merge-base')) {
          return ok(`${'b'.repeat(40)}\n`);
        }

        if (bashScript(call).includes('resolve_declared_required')) {
          return ok(JSON.stringify(['test', 'lint', 'GAIA-Audit']));
        }

        if (!isCheckRunsRead(call)) return undefined;

        const rows = [
          {id: 1, name: 'test', state: 'success', url: ''},
          ...(lintConclusion === undefined ?
            []
          : [{id: 2, name: 'lint', state: lintConclusion, url: ''}]),
        ];

        return ok(rows.map((row) => JSON.stringify(row)).join('\n'));
      });
      const stopping = {
        file: 'src/a.ts',
        id: 'review#1',
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'a null id crashes the reader',
      };
      const records = '/main/.gaia/local/protected/audit';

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

      const flow = vi.fn<AuditFlow>(async () => {});

      await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(2);
      expect(output.stderr).toContain('required check lint');
      expect(flow).not.toHaveBeenCalled();
      expect(effects.spawned).toEqual([]);
      expect(effects.files.has(RECORD)).toBe(false);
    }
  );

  // The flow ignores such an accept and waits for CI itself.
  test('starts on an accepted park with an unstarted required check when the branch changes the accept recorder', async () => {
    const effects = passingEffects((call) => {
      if (call.command === 'git' && call.args.includes('merge-base')) {
        return ok(`${'b'.repeat(40)}\n`);
      }

      if (call.command === 'git' && call.args.includes('--quiet')) {
        return call.args.includes('diff') ? fail('', 1) : undefined;
      }

      return bashScript(call).includes('resolve_declared_required') ?
          ok(JSON.stringify(['test', 'lint']))
        : undefined;
    });
    const stopping = {
      file: 'src/a.ts',
      id: 'review#1',
      isSecurity: false,
      number: 1,
      severity: 'Major',
      summary: 'a null id crashes the reader',
    };
    const records = '/main/.gaia/local/protected/audit';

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
    effects.files.set(
      `${records}/accept-${HEAD}.json`,
      JSON.stringify({
        accepted: [
          {at: '2026-12-08T00:00:00Z', finding: stopping, reason: 'by design'},
        ],
        head: HEAD,
        pr: 12,
        schema: 1,
      })
    );

    const flow = vi.fn<AuditFlow>(async () => {});

    await runAudit(effects, OPTIONS, flow);

    expect(flow.mock.calls).toHaveLength(1);
  });
});
