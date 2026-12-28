import {describe, expect, test} from 'vitest';
import {AuditStop, unfinishedPark} from '../audit-stop.js';
import {waitForCi} from '../ci.js';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import type {FlowContext} from '../state.js';
import {timeStage} from '../state.js';
import {succeeded} from '../step-helpers.js';
import {finding as findingWith} from './comment-fixtures.js';
import {fail, ok} from './fake-effects.js';
import {
  bashScript,
  captureOutput,
  eventsOf,
  HEAD,
  isGh,
  OPTIONS,
  output,
  parkCall,
  passingEffects,
  recordOf,
  throwing,
} from './index-harness.js';

captureOutput();

const driverReason = (errorClass: string): string =>
  `driver error: ${errorClass}, details recorded locally`;

describe('runAudit', () => {
  // Raw output reaches the audit as a thrown error or as a failed step that
  // parks. Either way the published surfaces get none of it.
  const rawOutput = 'boom PLANTED-MARKER /private/a.ts';

  test.each<[string, number, string, boolean, AuditFlow]>([
    [
      'a driver error',
      1,
      driverReason('TypeError'),
      true,
      throwing(new TypeError(rawOutput)),
    ],
    [
      "a driver error carrying a failed command's stderr",
      1,
      driverReason('Error'),
      true,
      async () => {
        succeeded('gh pr view', fail(rawOutput));
      },
    ],
    [
      'a refused CI wait',
      3,
      'the CI wait was refused',
      false,
      async (session) => {
        await waitForCi({
          auditFolder: session.preflight.auditFolder,
          effects: session.effects,
          machineryRoot: session.preflight.machineryRoot,
          pr: session.options.pr,
          preAuditHead: session.preflight.preAuditHead,
          root: session.options.root,
          state: session.state,
        } as FlowContext);
      },
    ],
  ])(
    '%s parks with a published reason free of the raw output',
    async (_title, exitCode, reason, isDriverError, flow) => {
      const effects = passingEffects(undefined, (call) =>
        bashScript(call).includes('pr-wait-merge.sh') ?
          fail(rawOutput, 2)
        : undefined
      );

      await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(exitCode);
      expect(recordOf(effects)).toMatchObject({reason, verdict: 'parked'});
      expect(parkCall(effects)).toBeDefined();

      // The raw output stays in the local event (and, for a driver error, on
      // stderr), and nothing else the run wrote or ran carries it.
      const published = [...effects.files]
        .filter(([file]) => !file.endsWith('events.jsonl'))
        .map(([, text]) => text);

      expect(published.length).toBeGreaterThan(0);
      expect(JSON.stringify([published, effects.runs])).not.toContain(
        'PLANTED-MARKER'
      );
      expect(eventsOf(effects)).toContain('PLANTED-MARKER');
      expect(output.stderr.includes('PLANTED-MARKER')).toBe(isDriverError);
    }
  );

  test.each<[string, Error, boolean]>([
    ['an unfinished park', unfinishedPark('CI did not finish'), true],
    ['a driver error', new TypeError('boom'), true],
    ['an unmarked park', new AuditStop('parked', 'final gate: e2e'), false],
  ])(
    'after %s the summary says nothing blocks the merge only when the reason does not',
    async (_title, error, isSaid) => {
      const effects = passingEffects();

      await runAudit(effects, OPTIONS, async (session) => {
        session.state.reviewedHead = HEAD;

        throw error;
      });

      const comment = [...effects.files].find(([file]) =>
        file.endsWith('pr-comment.md')
      )?.[1];

      expect(comment).toContain('GAIA Audit: Parked');
      expect(
        comment?.includes('It found no problem that blocks the merge.')
      ).toBe(isSaid);
    }
  );

  // A diff with no text means the pull request did not change the file; one
  // git cannot read counts the finding as the pull request's own.
  test.each([
    ['outside the pull request', ok(''), 'Out of scope: needs its own issue'],
    ['it cannot place', fail('bad'), 'Would need another audit run'],
  ])(
    'a park tags an unfixed finding %s by whose lines it is on',
    async (_title, diff, tag) => {
      const effects = passingEffects((call) =>
        (
          call.command === 'git' &&
          call.args.some((argument) => argument.includes('src/a.ts'))
        ) ?
          diff
        : undefined
      );

      await runAudit(effects, OPTIONS, async (session) => {
        session.state.findings.push(
          findingWith({outcome: 'recorded', severity: 'Minor'})
        );

        throw unfinishedPark('CI did not finish');
      });

      expect(
        [...effects.files].find(([file]) => file.endsWith('pr-comment.md'))?.[1]
      ).toContain(tag);
    }
  );

  test.each([
    ['links a title at the audited head', {raisedAt: HEAD}, true],
    ['keeps a title plain when its commit is unknown', {}, false],
    [
      'links the file a citation with a line number names',
      {file: 'src/a.ts:4', raisedAt: HEAD},
      true,
    ],
    [
      'keeps a title plain when the head holds no such file',
      {file: 'src/gone.ts', raisedAt: HEAD},
      false,
    ],
  ])('the published comment %s', async (_title, fields, isLinked) => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.findings.push(
        findingWith({outcome: 'recorded', ...fields})
      );

      throw unfinishedPark('CI did not finish');
    });

    const comment =
      [...effects.files].find(([file]) =>
        file.endsWith('pr-comment.md')
      )?.[1] ?? '';

    expect(
      comment.includes(`](https://github.com/o/r/blob/${HEAD}/src/a.ts#L4)`)
    ).toBe(isLinked);
    expect(comment.includes('](https://github.com/o/r/blob/')).toBe(isLinked);
  });

  test('an unattended run that fails in setup still says how to rerun it', async () => {
    const effects = passingEffects((call) => {
      if (bashScript(call).includes('autonomy_session_headless')) {
        return ok(' headless');
      }

      return bashScript(call).includes('print_child_settings') ?
          fail('no settings', 1)
        : undefined;
    });

    await runAudit(effects, OPTIONS, async () => {
      throw new Error('the flow ran');
    });

    const textOf = (name: string): string | undefined =>
      [...effects.files].find(([file]) => file.endsWith(name))?.[1];

    expect(textOf('park-comment.md')).toContain('gaia audit run');
    expect(textOf('pr-comment.md')).not.toContain(
      'The session that ran the audit offers'
    );
  });

  test("the summary's closing time is the run's own wall time across timed stages", async () => {
    const effects = passingEffects();

    const flow: AuditFlow = async (session) => {
      const context = {
        auditFolder: session.preflight.auditFolder,
        effects,
        state: session.state,
      };
      const stages = [
        ['Checks', 60_000],
        ['Security tests', 30_000],
        ['Waiting for CI', 120_000],
      ] as const;

      for (const [name, ms] of stages) {
        await timeStage(context, name, () => {
          effects.advance(ms);
        });
      }

      effects.advance(10_000);
    };

    await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(0);

    const comment =
      [...effects.files].find(([file]) =>
        file.endsWith('pr-comment.md')
      )?.[1] ?? '';

    expect(comment).toContain('## 🟢 GAIA Audit: Clean\n');
    expect(comment).toContain('Cost and time: $0.00, 3m40s');
    expect(comment).toContain('wall_seconds=220 ');
  });

  test('a failed publish exits 1 and says so', async () => {
    const effects = passingEffects((call) =>
      isGh(call, 'repo', 'view') ? fail('offline') : undefined
    );

    await expect(runAudit(effects, OPTIONS, async () => {})).resolves.toBe(1);
    expect(output.stderr).toContain('publishing failed');
    expect(output.stdout).toContain(`audit publish-failed head ${HEAD}\n`);
    expect(output.stdout).not.toContain('audit clean');
  });
});
