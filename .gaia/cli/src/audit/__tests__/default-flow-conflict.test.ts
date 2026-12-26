import {describe, expect, test} from 'vitest';
import type {StoppingFinding} from '../accept.js';
import {numberStopping} from '../accept.js';
import {AuditStop} from '../audit-stop.js';
import {challengeFindings} from '../challenge.js';
import {VERDICT_TEXT_LIMIT} from '../citation.js';
import {runDefaultFlow} from '../default-flow.js';
import {replyingCall} from './challenge-fixtures.js';
import type {Script} from './default-flow-harness.js';
import {protectedMajor} from './default-flow-harness.js';

const CONFLICT =
  'REQUIREMENT-CONFLICT: "R1: names are kept as typed" vs "R2: names are trimmed"';
const PRECEDENCE = 'when R1 and R2 disagree, R2 wins';

// A protected Major the fix leaves open, put to the real challenger and judge,
// each answering by its step name.
const conflictRun = (
  replies: Record<string, string>,
  script: Script = {}
): ReturnType<typeof protectedMajor> & {calledSteps: string[]} => {
  const run = protectedMajor(script);
  const {call, specs} = replyingCall(replies);

  run.context.call = call;
  run.context.state.requirements = [
    {id: 'R1', source: 'pr body', text: 'names are kept as typed'},
    {id: 'R2', source: 'pr body', text: 'names are trimmed'},
    {id: 'R3', source: 'pr body', text: PRECEDENCE},
  ];
  run.steps.challengeFindings = challengeFindings;

  return {
    ...run,
    get calledSteps(): string[] {
      return specs.map((spec) => spec.step);
    },
  };
};

const judged = (decision: string, evidence: string, approach = ''): string =>
  JSON.stringify({approach, decision, evidence, reasoning: 'ruled'});

describe('a requirement conflict on the default route', () => {
  test('the judge rules on it, and with no stated precedence the run parks on a numbered conflict', async () => {
    const run = conflictRun({
      'challenge-first-review-1': CONFLICT,
      'judge-first-review-1': judged('park', ''),
    });
    const stop = await runDefaultFlow(run.context, run.steps).catch(
      (error: unknown) => error
    );

    expect(run.calledSteps).toEqual([
      'challenge-first-review-1',
      'judge-first-review-1',
    ]);
    expect(stop).toBeInstanceOf(AuditStop);
    expect(stop).toMatchObject({
      message:
        'the Major finding first-review#1 conflicts with a stated requirement: every repair breaks another',
      verdict: 'parked',
    });
    expect(numberStopping((stop as AuditStop).stopping)).toMatchObject([
      {id: 'first-review#1', isConflict: true, number: 1},
    ]);
  });

  test("a refute quoting the brief's stated precedence settles it, and the run does not park on it", async () => {
    const run = conflictRun({
      'challenge-first-review-1': CONFLICT,
      'judge-first-review-1': judged('refute', `R3: ${PRECEDENCE}`),
    });

    await runDefaultFlow(run.context, run.steps);

    expect(run.context.state.findings[0]).toMatchObject({
      outcome: 'disputed',
      refutation: {by: 'Requirements'},
    });
  });

  test('attended, a judge redirect parks on the finding with the repair it named', async () => {
    const run = conflictRun({
      'challenge-first-review-1': CONFLICT,
      'judge-first-review-1': judged(
        'redirect',
        `R3: ${PRECEDENCE}`,
        'trim only on save'
      ),
    });
    const stop = await runDefaultFlow(run.context, run.steps).catch(
      (error: unknown) => error
    );

    expect(stop).toBeInstanceOf(AuditStop);
    expect(stop).toMatchObject({
      message:
        'the judge redirected the Major finding first-review#1, which the audit fixes only once: trim only on save',
      stopping: [run.context.state.findings[0]],
      verdict: 'parked',
    });
  });

  test('a redirect park keeps the repair of a finding marked security only by its words out of the reason', async () => {
    const run = conflictRun(
      {
        'challenge-security-1': CONFLICT,
        'judge-security-1': judged(
          'redirect',
          `R3: ${PRECEDENCE}`,
          'trim only on save'
        ),
      },
      {
        review: [
          {
            file: '.claude/hooks/x.sh',
            isFlaggedSecurity: false,
            isSecurity: true,
            severity: 'Major',
          },
        ],
      }
    );
    const stop = await runDefaultFlow(run.context, run.steps).catch(
      (error: unknown) => error
    );

    expect(stop).toBeInstanceOf(AuditStop);
    expect((stop as AuditStop).message).toContain(
      'the repair is recorded locally'
    );
    expect((stop as AuditStop).message).not.toContain('trim only on save');
  });

  test('a redirect park keeps the repair to the verdict text limit', async () => {
    const run = conflictRun({
      'challenge-first-review-1': CONFLICT,
      'judge-first-review-1': judged(
        'redirect',
        `R3: ${PRECEDENCE}`,
        'x'.repeat(VERDICT_TEXT_LIMIT + 50)
      ),
    });
    const stop = await runDefaultFlow(run.context, run.steps).catch(
      (error: unknown) => error
    );

    expect((stop as AuditStop).message).toMatch(
      new RegExp(`: x{${VERDICT_TEXT_LIMIT}}$`)
    );
  });

  test('on the rerun, an accepted conflict is settled before the fix or the challenger reads it', async () => {
    const run = conflictRun({'challenge-first-review-1': 'STANDS: it breaks'});
    const accepted: StoppingFinding = {
      file: '.claude/hooks/x.sh',
      id: 'first-review#1',
      isConflict: true,
      isSecurity: false,
      line: 3,
      number: 1,
      severity: 'Major',
      summary: 'a defect',
    };

    run.context.state.headAccepts = [
      {finding: accepted, reason: 'R1 is the intended behavior'},
    ];

    await runDefaultFlow(run.context, run.steps);

    expect(run.log).not.toContain('fix review first-review#1');
    expect(run.calledSteps).toEqual([]);
    expect(run.context.state.findings[0]?.outcome).toBe('recorded');
  });

  test('a conflict accepted only on an earlier head is fixed again, not settled', async () => {
    const run = conflictRun({'challenge-first-review-1': 'STANDS: it breaks'});
    const accepted: StoppingFinding = {
      file: '.claude/hooks/x.sh',
      id: 'first-review#1',
      isConflict: true,
      isSecurity: false,
      line: 3,
      number: 1,
      severity: 'Major',
      summary: 'a defect',
    };

    run.context.state.everyAccept = [
      {finding: accepted, reason: 'R1 is the intended behavior'},
    ];
    run.context.state.headAccepts = [];

    await runDefaultFlow(run.context, run.steps).catch(() => undefined);

    expect(run.log).toContain('fix review first-review#1');
  });
});
