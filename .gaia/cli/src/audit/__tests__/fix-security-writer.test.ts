import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {renderComment} from '../comment.js';
import {findingsPark} from '../discarded-test.js';
import {runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {threatModelFile} from '../machinery.js';
import {behaviors, testFile} from './fix-security-fixtures.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  scriptedCalls,
  sessionless,
  worldEffects,
  writer,
} from './fix-world.js';

describe('the security writer', () => {
  test('a written test that passes is committed with the fix', async () => {
    const world = newWorld();
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs[1]).toMatchObject({
      agent: 'security-test-writer',
      kind: 'security-writer',
      shape: 'agentWrite',
    });
    expect(specs[1]?.prompt).toContain(
      `Threat model: ${threatModelFile(context.machineryRoot)}`
    );
    expect(outcome.isCommitted).toBe(true);
    expect(world.runs).toContainEqual([
      'pnpm',
      '-C',
      'apps/web',
      'exec',
      'vitest',
      'run',
      'app/routes/x.test.ts',
    ]);
    expect(context.state.securityTests).toEqual([
      expect.objectContaining({file: testFile, status: 'passing'}),
    ]);
  });

  test('a written test runs from the package that owns it', async () => {
    const cliTestFile = '.gaia/cli/src/audit/__tests__/x.test.ts';
    const world = newWorld();
    const effects = worldEffects(world);

    effects.files.set('/tree/.gaia/cli/package.json', '{}');

    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: cliTestFile, status: 'written'}),
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(world.runs).toContainEqual([
      'pnpm',
      '-C',
      '.gaia/cli',
      'exec',
      'vitest',
      'run',
      'src/audit/__tests__/x.test.ts',
    ]);
  });

  test('a writer edit refused twice is held out', async () => {
    const world = newWorld({writerChecks: [1, 1], writerDelta: [testFile]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      idle,
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(specs[2]?.resume).toBe('security-writer-session');
    expect(context.state.tests).toEqual([
      'A security test edit was refused and reverted.',
    ]);
    expect(effects.files.get(`${AUDIT}/events.jsonl`)).toContain(
      '"behavior":"only owners read"'
    );
    expect(effects.runs.some((run) => run.command === 'rm')).toBe(true);
  });

  test('a test red after one code fix is held out for the judge', async () => {
    const world = newWorld({securityRuns: [1, 1]});
    const effects = worldEffects(world);
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(specs[2]?.prompt).toContain('A security test written for this fix');
    expect(outcome.heldOut).toHaveLength(1);
    expect(outcome.heldOut[0]).toMatchObject({
      challenger: 'stands',
      file: testFile,
      severity: 'Major',
    });
    expect(context.state.findings).toContain(outcome.heldOut[0]);
    expect(context.state.securityTests).toEqual([
      expect.objectContaining({file: testFile, status: 'held-out'}),
    ]);
  });

  test("a fixer restarted after the writer is told the writer's tests are not its own", async () => {
    const world = newWorld({securityRuns: [1, 0]});
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call, specs} = scriptedCalls([
      sessionless(fixer(world, effects, {behaviors})),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(specs[2]?.prompt).toContain(
      `never edit or declare them: ${testFile}`
    );
  });

  test('the audit summary counts a held-out security test, never naming its file or title', async () => {
    const world = newWorld({securityRuns: [1, 1]});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    const title = 'refuses a stranger';

    expect(context.state.securityTests).toEqual([
      {file: testFile, status: 'held-out', title},
    ]);

    const comment = renderComment({
      ...context.state,
      calls: [],
      head: 'a'.repeat(40),
      isSpecialistRequested: false,
      pricedCalls: [],
      reason: '',
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 1,
    });

    expect(comment).toContain(
      'Tests: 1 security test fails after one code fix and was held out of the commit.'
    );
    expect(comment).not.toContain(testFile);
    expect(comment).not.toContain(title);
    expect(comment).toContain(
      'Diverted security findings: 1, 1 not fixed (recorded locally, not shown).'
    );
  });

  test('an abandoned fix round claims no security tests and says why it was abandoned', async () => {
    const world = newWorld({gate: {unit: [1, 1]}});
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(outcome.isCommitted).toBe(false);

    const comment = renderComment({
      ...context.state,
      calls: [],
      head: 'a'.repeat(40),
      isSpecialistRequested: false,
      pricedCalls: [],
      reason: '',
      stoppingFindings: [],
      verdict: 'clean',
      wallSeconds: 1,
    });

    expect(comment).not.toContain('for the fixes');
    expect(comment).not.toContain(testFile);
    expect(comment).toContain(
      '- Fix round 1 was abandoned (gate failed at unit); none of its fixes was committed.'
    );
  });

  test('an abandoned fix round leaves no held-out finding standing for a test the reset took out of the tree', async () => {
    const world = newWorld({gate: {unit: [1, 1]}, securityRuns: [1, 1]});
    const effects = worldEffects(world);

    effects.files.set('/tree/apps/web/package.json', '{}');
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);
    const raised = context.state.findings.filter(
      (entry) => entry.file === testFile
    );

    expect(outcome.isCommitted).toBe(false);
    expect(outcome.heldOut).toEqual([]);
    expect(raised.map((entry) => entry.outcome)).toEqual(['recorded']);

    // Even with every other finding settled, the proven hole blocks clean.
    for (const entry of context.state.findings) {
      if (entry.outcome === 'open') entry.outcome = 'fixed';
    }

    expect(() => {
      settleLeftovers(context);
    }).toThrow(
      findingsPark(
        new AuditStop(
          'parked',
          'an abandoned fix discarded a failing security test (recorded locally)'
        )
      )
    );
    expect(effects.files.get(`${AUDIT}/events.jsonl`)).toContain(
      `"finding":"${raised[0]?.id ?? ''}"`
    );
  });

  test.each([
    ['git add', 'git add refused'],
    ['a commit hook', 'commit refused'],
    ['the fix verifier', 'the fix verifier refused it'],
  ] as const)(
    'an abandoned fix that %s refused gives its findings the public label, never the raw output',
    async (source, label) => {
      const raw = 'SECRET-OUTPUT /private/diverted-file.ts';
      const world = newWorld({
        addExit: source === 'git add' ? 128 : 0,
        commitExit: source === 'a commit hook' ? 1 : 0,
        verdicts:
          source === 'the fix verifier' ?
            [[`undeclared-path: ${raw}`], [`undeclared-path: ${raw}`]]
          : [],
      });
      const effects = worldEffects(world);
      const {run, runAsync} = effects;

      // The world's refusals print a bare word; these print `raw` instead.
      effects.run = (command, args, options) => {
        const result = run(command, args, options);
        const isRefusedAdd = args.includes('add') && result.exitCode !== 0;

        return isRefusedAdd ? {...result, stderr: raw} : result;
      };

      effects.runAsync = async (command, args, options) => {
        const result = await runAsync(command, args, options);
        const isRefusedCommit =
          args.includes('commit') && result.exitCode !== 0;

        return isRefusedCommit ? {...result, stderr: raw} : result;
      };

      const fix = fixer(world, effects);
      const {call} = scriptedCalls([
        fix,
        // Only the verifier gets a second fixer attempt.
        ...(source === 'the fix verifier' ? [fix] : []),
      ]);
      const context = flowContext(effects, call);
      const target = finding();

      await runFix(context, 'round-1', [target]);

      // The judge reads the notes and publishes its ruling.
      expect(target.notes).toContain(`fix 1 failed: ${label}`);
      expect(JSON.stringify(target.notes)).not.toContain('SECRET-OUTPUT');
      expect(JSON.stringify(context.state.tests)).not.toContain(
        'SECRET-OUTPUT'
      );
    }
  );
});
