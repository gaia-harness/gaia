import {describe, expect, test} from 'vitest';
import type {ProcessResult} from '../../util/run-process.js';
import {
  BUILD_COST_END,
  BUILD_COST_START,
  resetCostTotal,
  withBuildCost,
} from '../build-cost.js';
import {runAudit} from '../index.js';
import type {FakeEffects} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {
  captureOutput,
  OPTIONS,
  passingEffects,
  RECORD,
} from './index-harness.js';
import {contextFor, isGh} from './publish-world.js';

captureOutput();

const tableWith = (total: string): string =>
  withBuildCost(
    'Description.',
    `${BUILD_COST_START}\n## Cost\n\n| Build | $1.00 | 1m0s | 1m0s |\n${total}\n${BUILD_COST_END}`
  );

const startRun = async (
  body: ProcessResult
): Promise<{bodyAtStart?: string; effects: FakeEffects}> => {
  const effects = passingEffects((call) =>
    isGh(call, 'pr', 'view', '12', '--json', 'body') ? body : undefined
  );
  let bodyAtStart: string | undefined;

  await runAudit(effects, OPTIONS, async () => {
    const edit = effects.runs.find((call) => isGh(call, 'pr', 'edit'));

    bodyAtStart = effects.files.get(edit?.args.at(-1) ?? '');
  });

  return {bodyAtStart, effects};
};

describe('another run starting', () => {
  const SHOWN = tableWith('| **Total** | **$1.00** | **1m0s** | **1m0s** |');
  const OPEN = tableWith('| **Total** | - | - | - |');

  test('takes the total out before its flow, and leaves the rest of the body', async () => {
    const {bodyAtStart} = await startRun(ok(SHOWN));

    expect(bodyAtStart).toBe(OPEN.trimEnd());
  });

  test('goes on when the total cannot be taken out', async () => {
    const {bodyAtStart, effects} = await startRun(fail('HTTP 502'));
    const folder = [...effects.files].find(([, text]) =>
      text.includes('cost-total-reset-failed')
    );

    expect(bodyAtStart).toBeUndefined();
    expect(folder?.[1]).toContain('HTTP 502');
    expect(effects.files.get(RECORD)).toBeDefined();
  });

  test('takes the total out again when the publish fails after writing it', async () => {
    let body = 'Description.';
    const effects: FakeEffects = passingEffects((call) => {
      if (isGh(call, 'pr', 'view', '12', '--json', 'body')) return ok(body);

      if (isGh(call, 'pr', 'edit')) {
        body = effects.files.get(call.args.at(-1) ?? '') ?? body;
      }

      return isGh(call, 'pr', 'ready') ? fail('HTTP 502') : undefined;
    });

    await runAudit(effects, OPTIONS, async () => {});

    expect(effects.runs.some((call) => isGh(call, 'pr', 'ready'))).toBe(true);
    expect(body).toContain('| **Total** | - | - | - |');
  });

  test.each([
    ['no total shown', OPEN],
    ['no block', 'Prose.\n| **Total** | 3 |\n'],
  ])('writes nothing with %s', (_title, body) => {
    const effects = fakeEffects({onRun: () => ok(body)});

    const context = contextFor(effects);

    resetCostTotal(effects, context, context);

    expect(effects.runs.filter((call) => isGh(call, 'pr', 'edit'))).toEqual([]);
  });
});
