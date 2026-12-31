import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {refutedSection} from '../comment-closed.js';
import {runDefaultFlow} from '../default-flow.js';
import {settleConflicts} from '../judge.js';
import {addFindings} from '../review.js';
import {summary} from './comment-fixtures.js';
import {harness, protectedMajor} from './default-flow-harness.js';
import type {FakeEffects} from './fake-effects.js';
import {finding} from './fix-world.js';
import {answerHead} from './run-harness.js';

describe('runDefaultFlow', () => {
  test('one review, one fix, the final gate with one repair, worthiness and CI, then clean', async () => {
    const {context, log, steps} = harness({review: [{severity: 'Minor'}]});

    await runDefaultFlow(context, steps);

    expect(log).toEqual([
      'review first-review',
      'fix review first-review#1',
      'final-gate repairs<=1',
      'prose since head-1',
      'worthiness',
      'ci',
    ]);
    expect(context.state.route).toBe('default');
    expect(context.state.routeReason).toBe(
      'specialist audit not offered: no signal fired'
    );
    // The head the signal read, which the later fixes are held against.
    expect(context.state.signalHead).toBe('head-1');
  });

  test('what a follow-up check left open joins the first fix, though the review does not raise it', async () => {
    const {context, log, steps} = harness({review: []});

    context.state.findings.push(
      finding({id: 'follow-up-review#1', source: 'follow-up-review'})
    );
    await runDefaultFlow(context, steps);

    expect(log).toContain('fix review follow-up-review#1');
  });

  test('authored Minors share the one fix with the Major one', async () => {
    const {context, log, steps} = harness({
      review: [{severity: 'Minor'}, {severity: 'Major'}],
    });

    context.isUnacceptedAuthored = () => true;
    await runDefaultFlow(context, steps);

    expect(log.slice(0, 3)).toEqual([
      'review first-review',
      'fix review first-review#1,first-review#2',
      'final-gate repairs<=1',
    ]);
  });

  test('no findings means no fix', async () => {
    const {context, log, steps} = harness({});

    await runDefaultFlow(context, steps);

    expect(log[1]).toBe('final-gate repairs<=1');
  });

  test('records the head its first review read, so a later run can start there', async () => {
    const {context, steps} = harness({});

    expect(context.state.reviewedHead).toBeUndefined();
    await runDefaultFlow(context, steps);

    expect(context.state.reviewedHead).toBe(context.preAuditHead);
  });

  test('a fired signal attended finishes the audit and names the offer, never escalating', async () => {
    const {context, log, steps} = harness({
      signal: ['.github/workflows/ci.yml changed'],
    });

    await runDefaultFlow(context, steps);

    expect(log.some((line) => line.startsWith('specialist'))).toBe(false);
    expect(context.state.routeReason).toBe(
      'specialist audit offered: .github/workflows/ci.yml changed'
    );
    expect(context.state.specialistAuditSignal?.isFired).toBe(true);
  });

  test('a fired signal unattended runs the specialist flow on top of the audit fix, instead of the audit tail', async () => {
    const {context, log, steps} = harness({
      isUnattended: true,
      review: [{severity: 'Major'}],
      signal: ['the review raised a Major: first-review#1'],
    });

    await runDefaultFlow(context, steps);

    expect(log).toEqual([
      'review first-review',
      'fix review first-review#1',
      'specialist specialist: audit, then specialist: the review raised a Major: first-review#1',
    ]);
  });

  test('no signal unattended stops after the audit', async () => {
    const {context, log, steps} = harness({isUnattended: true});

    await runDefaultFlow(context, steps);

    expect(log.at(-1)).toBe('ci');
  });

  test('a Critical or Major the fix left open parks without waiting for CI', async () => {
    const {context, log, steps} = harness({
      leavesOpen: true,
      review: [{severity: 'Critical'}],
    });

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(
      /a confirmed Critical was left open: first-review#1/
    );
    expect(log).not.toContain('ci');
  });

  test('a new CI failure gets two fixes, each with another wait; still red parks', async () => {
    const failure = {
      findings: [finding({id: 'ci#1', source: 'ci', summary: 'check x fails'})],
      kind: 'new-failures' as const,
    };
    const {context, log, steps} = harness({ci: [failure, failure, failure]});

    // The harness's HEAD is head-1, so the red commit is one the audit pushed.
    context.preAuditHead = 'head-0';

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(AuditStop);
    expect(log.filter((entry) => /^(?:ci$|fix ci)/u.test(entry))).toEqual([
      'ci',
      'fix ci ci#1',
      'ci',
      'fix ci ci#1',
      'ci',
    ]);
  });

  test('a fix of a check red on the pull request head is not one of the two', async () => {
    const failure = {
      findings: [finding({id: 'ci#1', source: 'ci', summary: 'check x fails'})],
      kind: 'new-failures' as const,
    };
    const {context, log, steps} = harness({
      ci: [failure, failure, failure, failure],
    });
    const {runFix} = steps;
    let head = context.preAuditHead;

    answerHead(context.effects as FakeEffects, () => head);

    steps.runFix = async (...fix) => {
      head = `${head}+`;

      return runFix(...fix);
    };

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(AuditStop);
    expect(log.filter((entry) => entry.startsWith('fix ci'))).toHaveLength(3);
  });

  test.each(['scope-exceeded', 'fixed'] as const)(
    'a carried %s Major the review re-reports by id reaches the fix',
    async (outcome) => {
      const {context, log, steps} = harness({});

      context.state.tier = {
        ancestor: 'a'.repeat(40),
        isSpecialistSeed: false,
        paths: ['src/b.ts'],
        priorFindings: [
          {
            file: 'src/b.ts',
            id: 'review#4',
            outcome,
            severity: 'Major',
            summary: 'carried',
          },
        ],
        reason: 'delta',
        tier: 'delta',
      };
      steps.runReview = async (flowContext_) =>
        addFindings(flowContext_, 'first-review', [
          {
            file: 'src/b.ts',
            id: 'review#4',
            severity: 'Major',
            summary: 'again',
          },
        ]);

      await runDefaultFlow(context, steps);

      expect(log).toContain('fix review review#4');
    }
  );
});

describe('a Major left open on a protected path', () => {
  test('a cited refute throws it out, keeping the reason, and the audit ends clean', async () => {
    const {context, log, steps} = protectedMajor({
      challenge: 'REFUTED: the guard at src/b.ts:12 rejects that input',
    });

    await runDefaultFlow(context, steps);

    expect(log).toContain('challenge first-review#1');
    expect(context.state.findings[0]).toMatchObject({
      challengerText: 'REFUTED: the guard at src/b.ts:12 rejects that input',
      outcome: 'refuted',
      refutation: {
        by: 'Challenger',
        reason: 'the guard at src/b.ts:12 rejects that input',
      },
    });
    expect(
      refutedSection(
        summary({findings: context.state.findings, verdict: 'parked'})
      )
    ).toEqual([
      '### Refuted',
      '',
      '- 🔴 **Major** · a defect.<br>Challenger: the guard at src/b.ts:12 rejects that input.',
      '  <details><summary>Impact and suggested fix</summary>',
      '',
      '  **Impact:** it breaks',
      '',
      '  **Suggested fix:** not given by the review',
      '',
      '  `.claude/hooks/x.sh:3`',
      '',
      '  </details>',
      '',
    ]);
  });

  test.each([
    ['no file:line citation', 'REFUTED: that cannot happen'],
    [
      'only a time or a port',
      'REFUTED: the hook only runs after 10:30 on localhost:8080',
    ],
    ['a file that does not exist', 'REFUTED: enforced at src/guard.ts:12'],
    ['a line past the end of the file', 'REFUTED: enforced at src/b.ts:900'],
    [
      'a slash-shaped token that is no file',
      'REFUTED: the hook only talks to redis-host/db:6379',
    ],
    [
      'a citation past the text the record keeps',
      `REFUTED: ${'x'.repeat(650)} src/b.ts:12`,
    ],
  ])('a refute citing %s stands and parks', async (_name, challenge) => {
    const {context, steps} = protectedMajor({challenge});

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(
      /a confirmed Major was left open: first-review#1/
    );
    expect(context.state.findings[0]?.challenger).toBe('stands');
  });

  test('a Major no challenger ruled on parks as a stopping finding, naming why', async () => {
    const {context, steps} = protectedMajor({});

    steps.challengeFindings = async (_context, findings) => {
      for (const entry of findings) entry.challenger = 'not-challenged';
    };

    const stop: unknown = await runDefaultFlow(context, steps).catch(
      (error: unknown) => error
    );

    expect(stop).toBeInstanceOf(AuditStop);
    expect((stop as AuditStop).message).toBe(
      'a confirmed Major was left open: first-review#1 (not challenged: the challenger call failed twice)'
    );
    expect((stop as AuditStop).stopping).toEqual([context.state.findings[0]]);
  });

  test('with several Majors left open, the park reason names one no challenger ruled on', async () => {
    const {context, steps} = harness({
      leavesOpen: true,
      protectedPaths: ['.claude/hooks/x.sh'],
      review: [
        {file: '.claude/hooks/x.sh', severity: 'Major'},
        {file: '.claude/hooks/x.sh', severity: 'Major'},
      ],
    });

    steps.challengeFindings = async (_context, findings) => {
      for (const entry of findings) {
        entry.challenger =
          entry.id === 'first-review#2' ? 'not-challenged' : 'stands';
      }
    };

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(
      'a confirmed Major was left open: first-review#2 (not challenged: the challenger call failed twice)'
    );
  });

  test('a downgrade becomes a Minor leftover', async () => {
    const {context, steps} = protectedMajor({
      challenge: 'DOWNGRADE Minor: only a log line is wrong',
    });

    await runDefaultFlow(context, steps);

    expect(context.state.findings[0]).toMatchObject({
      outcome: 'recorded',
      severity: 'Minor',
    });
    expect(context.state.leftovers).toEqual([
      expect.objectContaining({
        class: 'audit-recorded',
        path: '.claude/hooks/x.sh',
      }),
    ]);
  });

  test('a finding that stands parks', async () => {
    const {context, steps} = protectedMajor({});

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(
      /a confirmed Major was left open: first-review#1/
    );
  });

  test('a Major off the protected paths is not challenged', async () => {
    const {context, log, steps} = protectedMajor({protectedPaths: []});

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(AuditStop);
    expect(log.some((line) => line.startsWith('challenge'))).toBe(false);
  });

  test('a refute lowers the specialist-audit offer, which is read after the challenge', async () => {
    const {context, steps} = protectedMajor({
      challenge: 'REFUTED: the guard at src/b.ts:12 rejects that input',
    });

    await runDefaultFlow(context, steps);

    expect(context.state.specialistAuditSignal?.isFired).toBe(false);
    expect(context.state.routeReason).toBe(
      'specialist audit not offered: no signal fired'
    );
  });

  test('unattended, a cited refute is challenged first and the run reaches the default tail', async () => {
    const {context, log, steps} = protectedMajor({
      challenge: 'REFUTED: the guard at src/b.ts:12 rejects that input',
      isUnattended: true,
    });

    await runDefaultFlow(context, steps);

    expect(log).toContain('challenge first-review#1');
    expect(log.some((line) => line.startsWith('specialist'))).toBe(false);
    expect(log).toContain('worthiness');
  });

  test('unattended, a Major that stands is challenged and then escalates', async () => {
    const {context, log, steps} = protectedMajor({isUnattended: true});

    await runDefaultFlow(context, steps);

    expect(log.at(-2)).toBe('challenge first-review#1');
    expect(log.at(-1)).toMatch(
      /^specialist specialist: audit, then specialist/
    );
  });

  test('unattended, a discarded security test does not stop the escalation, which can re-prove it', async () => {
    const {context, log, steps} = protectedMajor({isUnattended: true});

    context.state.findings.push(
      finding({
        discardedTestTargets: ['first-review#9'],
        id: 'first-review#9',
        outcome: 'recorded',
      })
    );

    await runDefaultFlow(context, steps);

    expect(log.at(-1)).toMatch(/^specialist specialist:/);
  });

  test('attended, a discarded security test parks before the final gate', async () => {
    const {context, log, steps} = protectedMajor({
      challenge: 'REFUTED: the guard at src/b.ts:12 rejects that input',
    });

    context.state.findings.push(
      finding({
        discardedTestTargets: ['first-review#9'],
        id: 'first-review#9',
        outcome: 'recorded',
      })
    );

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(AuditStop);
    expect(log.some((line) => line.startsWith('final-gate'))).toBe(false);
    // Parks on the discarded test before spending the challenger's calls.
    expect(log.some((line) => line.startsWith('challenge'))).toBe(false);
  });

  test('a security Major is never challenged while its non-security sibling is, and parks', async () => {
    const {context, log, steps} = harness({
      challenge: 'REFUTED: the guard at src/b.ts:12 rejects that input',
      leavesOpen: true,
      protectedPaths: ['.claude/hooks/x.sh'],
      review: [
        {file: '.claude/hooks/x.sh', isSecurity: true, severity: 'Major'},
        {file: '.claude/hooks/x.sh', severity: 'Major'},
      ],
    });

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(
      /a confirmed Major was left open: a security finding/
    );
    expect(log).toContain('challenge first-review#2');
    expect(log).not.toContain('challenge first-review#1,first-review#2');
    expect(context.state.findings[0]?.challenger).toBeUndefined();
  });

  test('one marked security only by its words is challenged like any other', async () => {
    const {context, log, steps} = protectedMajor({
      review: [
        {
          file: '.claude/hooks/x.sh',
          isFlaggedSecurity: false,
          isSecurity: true,
          severity: 'Major',
        },
      ],
    });

    await expect(runDefaultFlow(context, steps)).rejects.toThrow(AuditStop);
    expect(log).toContain('challenge first-review#1');
  });

  test('passes the conflict settlement to the challenger', async () => {
    const {context, steps} = protectedMajor({});
    let received: unknown;

    steps.challengeFindings = async (_context, _findings, options) => {
      received = options.settleConflicts;
    };

    await runDefaultFlow(context, steps).catch(() => undefined);

    expect(received).toBe(settleConflicts);
  });
});
