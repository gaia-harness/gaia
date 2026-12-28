import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {closingLines} from '../closing-lines.js';
import {draftLine} from '../fix-draft.js';
import {runFix} from '../fix.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, ok} from './fake-effects.js';
import {
  finding,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

let printed = '';

beforeEach(() => {
  printed = '';
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    printed += String(text);

    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const UNDO = 'gh pr ready 7 --undo';
const PUSH = 'push';

// The pushes and draft conversions of a run of `fixes` fixes, in order.
const pushed = async (
  isDraft: string,
  {fixes = 1, isRefused = false}: {fixes?: number; isRefused?: boolean} = {}
) => {
  const world = newWorld();
  const effects: FakeEffects = worldEffects(world);
  const {run, runAsync} = effects;
  const order: string[] = [];

  effects.run = (command, args, options) => {
    const line = [command, ...args].join(' ');

    if (line.startsWith('gh pr view 7 --json isDraft')) return ok(isDraft);

    if (line !== UNDO) return run(command, args, options);

    order.push(line);

    return isRefused ? fail('drafts are not supported') : ok();
  };

  effects.runAsync = async (command, args, options) => {
    if (args.includes('push')) order.push(PUSH);

    return runAsync(command, args, options);
  };

  const {call} = scriptedCalls(
    Array.from({length: fixes}, () => fixer(world, effects))
  );
  const context = flowContext(effects, call);

  for (let round = 1; round <= fixes; round += 1) {
    await runFix(context, `round-${round}`, [finding()]);
  }

  return {context, order};
};

describe('the draft state before a push', () => {
  test('a ready pull request is drafted once, before the first push', async () => {
    const {context, order} = await pushed('false\n', {fixes: 2});

    expect(order).toEqual([UNDO, PUSH, PUSH]);
    expect(printed).toContain('converted pull request 7 to draft');
    expect(draftLine(context.state, 'parked')).toContain('is now a draft');
    expect(draftLine(context.state, 'clean')).toBeUndefined();
  });

  test('a draft is left alone', async () => {
    const {context, order} = await pushed('true\n');

    expect(order).toEqual([PUSH]);
    expect(printed).toBe('');
    expect(draftLine(context.state, 'parked')).toBeUndefined();
  });

  test('a refused conversion prints one line, and the run goes on', async () => {
    const {context, order} = await pushed('false\n', {
      fixes: 2,
      isRefused: true,
    });

    expect(order).toEqual([UNDO, PUSH, PUSH]);
    expect(printed.trim().split('\n')).toEqual([
      expect.stringContaining('could not convert pull request 7 to draft'),
    ]);
    expect(draftLine(context.state, 'parked')).toBeUndefined();
  });

  test('the closing lines follow the published verdict, not the one before publishing', async () => {
    const {context} = await pushed('false\n');
    const summary = {
      exemptedFiles: [],
      verdict: 'clean',
    } as unknown as Parameters<typeof closingLines>[2]['summary'];

    expect(
      closingLines(context, context.state, {
        movedAside: undefined,
        securityRecord: undefined,
        summary,
        verdict: 'publish-failed',
      }).join('\n')
    ).toContain('is now a draft');
    expect(draftLine(context.state, 'publish-failed')).toContain(
      'may still be a draft'
    );
  });

  test('a run that commits nothing drafts nothing', async () => {
    const world = newWorld();
    const effects = worldEffects(world);
    const {call} = scriptedCalls([]);

    await runFix(flowContext(effects, call), 'round-1', []);

    expect(effects.runs.filter(({command}) => command === 'gh')).toEqual([]);
  });
});
