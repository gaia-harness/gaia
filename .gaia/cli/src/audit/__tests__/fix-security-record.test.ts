import {describe, expect, test} from 'vitest';
import {FINDINGS_END, FINDINGS_START, renderComment} from '../comment.js';
import {runFix} from '../fix.js';
import {settleLeftovers} from '../leftover-settle.js';
import {behaviors, testFile} from './fix-security-fixtures.js';
import type {World} from './fix-world.js';
import {
  AUDIT,
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

describe('the security writer', () => {
  test('a held-out security test finding keeps its path out of the summary, finding markers and leftovers', async () => {
    const world = newWorld({securityRuns: [1, 1]});
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {file: testFile, status: 'written'}),
      fixer(world, effects),
    ]);
    const context = flowContext(effects, call);
    const outcome = await runFix(context, 'round-1', [finding()]);

    expect(outcome.heldOut).toEqual([
      expect.objectContaining({file: testFile}),
    ]);
    expect(context.state.findings).toContain(outcome.heldOut[0]);

    // The outcome settleLeftovers carries a finding into the leftovers with,
    // so only the diversion keeps this one out of them.
    for (const held of outcome.heldOut) held.outcome = 'recorded';
    settleLeftovers(context);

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

    const between = (start: string, end: string): string => {
      const from = comment.indexOf(start);
      const to = comment.indexOf(end, from);

      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeGreaterThan(from);

      return comment.slice(from, to);
    };
    const findingMarkers = between(FINDINGS_START, FINDINGS_END);
    const leftovers = between(
      '<!-- gaia-audit-leftovers:start -->',
      '<!-- gaia-audit-leftovers:end -->'
    );

    expect(comment).not.toContain(testFile);
    expect(findingMarkers).not.toContain(testFile);
    expect(findingMarkers).toContain('<!-- gaia-audit-diverted: 1 -->');
    expect(leftovers).not.toContain(testFile);
    expect(
      context.state.leftovers.some((leftover) => leftover.path === testFile)
    ).toBe(false);
    expect(comment).toContain(
      'Diverted security findings: 1, 1 not fixed (recorded locally, not shown).'
    );
  });

  test('a sibling path the fixer reports for a security finding is recorded as a security finding, out of the public summary', async () => {
    const siblingFile = 'src/sibling-of-a-security-hole.ts';
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        entries: [
          {
            changed_paths: ['src/a.ts'],
            disposition: 'fixed',
            siblings: [siblingFile],
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding({isSecurity: true})]);

    const sibling = context.state.findings.find(
      (entry) => entry.file === siblingFile
    );

    expect(sibling).toEqual(expect.objectContaining({isSecurity: true}));

    settleLeftovers(context);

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

    expect(comment).not.toContain(siblingFile);
    expect(
      context.state.leftovers.some((leftover) => leftover.path === siblingFile)
    ).toBe(false);
  });

  test('a stale reference path the fixer reports for a security finding is recorded as a security finding, out of the public summary and leftovers', async () => {
    const staleFile = 'src/names-a-security-hole.ts';
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        entries: [
          {
            changed_paths: ['src/a.ts'],
            disposition: 'fixed',
            stale_references: [staleFile],
          },
        ],
      }),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding({isSecurity: true})]);

    const stale = context.state.findings.find(
      (entry) => entry.file === staleFile
    );

    expect(stale).toEqual(expect.objectContaining({isSecurity: true}));

    settleLeftovers(context);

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

    expect(comment).not.toContain(staleFile);
    expect(
      context.state.leftovers.some((leftover) => leftover.path === staleFile)
    ).toBe(false);
  });

  test('cannot_write is recorded', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      writer(world, effects, {
        reason: 'no entry point',
        status: 'cannot_write',
      }),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(context.state.tests).toEqual([
      'A security test could not be written.',
    ]);

    const events = effects.files.get(`${AUDIT}/events.jsonl`) ?? '';

    expect(events).toContain('"behavior":"only owners read"');
    expect(events).toContain('"reason":"no entry point"');
  });

  test('two behaviors that cannot be written leave one public note and two local events', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([
      fixer(world, effects, {
        behaviors: [
          {behavior: 'only owners read', kind: 'access'},
          {behavior: 'tokens are never logged', kind: 'secrets'},
        ],
      }),
      writer(world, effects, {
        reason: 'no entry point',
        status: 'cannot_write',
      }),
      writer(world, effects, {reason: 'no logger', status: 'cannot_write'}),
    ]);
    const context = flowContext(effects, call);

    await runFix(context, 'round-1', [finding()]);

    expect(context.state.tests).toEqual([
      'A security test could not be written.',
    ]);

    const events = effects.files.get(`${AUDIT}/events.jsonl`) ?? '';

    expect(events).toContain('"behavior":"only owners read"');
    expect(events).toContain('"behavior":"tokens are never logged"');
  });

  test.for<{
    note: string;
    path: string;
    status: string;
    worldOptions: Partial<World>;
  }>([
    {
      note: 'A security test could not be written.',
      path: 'cannot_write',
      status: 'cannot_write',
      worldOptions: {},
    },
    {
      note: 'A security test edit was refused and reverted.',
      path: 'a refused edit',
      status: 'written',
      worldOptions: {writerChecks: [1, 1], writerDelta: [testFile]},
    },
  ])(
    "the behavior's kind stays in the local event log, never the public audit summary ($path)",
    async ({note, status, worldOptions}) => {
      const world = newWorld(worldOptions);
      const effects = worldEffects(world);
      const {call, specs} = scriptedCalls([
        fixer(world, effects, {
          behaviors: [{behavior: 'only owners read', kind: 'access'}],
        }),
        writer(world, effects, {
          file: testFile,
          reason: 'no entry point',
          status,
        }),
        idle,
      ]);
      const context = flowContext(effects, call);

      await runFix(context, 'round-1', [finding()]);

      expect(specs[1]?.prompt).toContain('access');
      expect(context.state.tests).toEqual([note]);
      expect(effects.files.get(`${AUDIT}/events.jsonl`)).toContain(
        '"behaviorKind":"access"'
      );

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

      expect(comment).toContain(note);
      expect(comment).not.toContain('access');
    }
  );
});
