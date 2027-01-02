/** The file GAIA's mod draws a running audit from, as a run writes it. */
import {expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {runAudit} from '../index.js';
import {announcedStage} from '../progress-file.js';
import type {FakeEffects} from './fake-effects.js';
import {argvOf, flushMacrotask} from './fake-effects.js';
import {
  callSpec,
  captureOutput,
  OPTIONS,
  output,
  passingEffects,
} from './index-harness.js';

captureOutput();

const SESSION = {...OPTIONS, sessionId: 'session-1'};
const FILE = '/main/.gaia/local/cache/shared/audit-progress/session-1.12.json';

type Written = {
  pr: number;
  renewedAt: number;
  startedAt: number;
  steps: {endedAt?: number; name: string; startedAt: number}[];
};

const readFile = (effects: FakeEffects): Written =>
  JSON.parse(effects.files.get(FILE) ?? '') as Written;

// Each of the flow's steps' start and end in seconds since the audit started,
// without the run's own closing step.
const stepSpans = (effects: FakeEffects): unknown[] => {
  const {startedAt, steps} = readFile(effects);
  const seconds = (time?: number): number | undefined =>
    time === undefined ? undefined : (time - startedAt) / 1000;

  return steps
    .filter((step) => step.name !== 'Posting result')
    .map((step) => [step.name, seconds(step.startedAt), seconds(step.endedAt)]);
};

test('steps that overlap each have a start and an end, and calls of one kind together are one step', async () => {
  const effects = passingEffects();
  let spans: unknown[] = [];

  await runAudit(effects, SESSION, async (session) => {
    session.startStep('Review')();
    effects.advance(1000);

    const waited = session.startStep('Waiting for CI');

    effects.advance(1000);

    const first = session.startStep('Second look');
    const second = session.startStep('Second look');

    effects.advance(1000);
    first();
    effects.advance(1000);
    second();
    effects.advance(1000);
    spans = stepSpans(effects);
    waited();
    session.startStep('Security tests 2');
    spans.push(...stepSpans(effects).slice(1));
  });

  expect(spans).toEqual([
    ['Review', 0, 0],
    ['Waiting for CI', 1, undefined],
    ['Second look', 2, 4],
    ['Waiting for CI', 1, 5],
    ['Second look', 2, 4],
    ['Security tests', 5, undefined],
  ]);
  expect(readFile(effects).pr).toBe(12);
});

test('a model call is a step, and each of its tries gets its end when the call fails', async () => {
  const effects = passingEffects();

  await runAudit(effects, SESSION, async (session) => {
    await session.call({...callSpec('judge'), label: 'Judge: a finding'});
  });

  const spans = stepSpans(effects);

  expect(spans.length).toBeGreaterThan(0);
  for (const span of spans) expect(span).toEqual(['Judge', 0, 0]);
});

test('a step without a model call that fails gets its end too', async () => {
  const effects = passingEffects();

  await runAudit(effects, SESSION, async (session) => {
    const context = {
      auditFolder: session.preflight.auditFolder,
      effects,
      startStep: session.startStep,
      state: session.state,
    };

    await announcedStage(context, 'Checks', () => {
      effects.advance(2000);

      throw new Error('the gate broke');
    }).catch(() => {});
  });

  expect(stepSpans(effects)).toEqual([['Checks', 0, 2]]);
});

test('the file is renewed each minute of a long step, and removed when the audit ends', async () => {
  const effects = passingEffects();
  const ages: number[] = [];

  await runAudit(effects, SESSION, async (session) => {
    session.startStep('Waiting for CI');

    for (let minute = 0; minute < 3; minute += 1) {
      effects.advance(60_000);

      const {renewedAt, startedAt} = readFile(effects);

      ages.push((renewedAt - startedAt) / 60_000);
    }

    expect(effects.runs.map(argvOf)).not.toContainEqual(['rm', '-f', FILE]);
  });

  expect(ages).toEqual([1, 2, 3]);
  expect(effects.runs.map(argvOf)).toContainEqual(['rm', '-f', FILE]);

  const written = effects.files.get(FILE);

  effects.advance(60 * 60_000);
  await flushMacrotask();

  expect(effects.files.get(FILE)).toBe(written);
});

test('the file names Posting result while the verdict goes out, and is removed only after', async () => {
  const seen: unknown[] = [];
  const effects: FakeEffects = passingEffects((call) => {
    if (argvOf(call).includes('context=GAIA-Audit')) {
      seen.push({
        isRemoved: effects.runs.some((run) => argvOf(run).includes(FILE)),
        step: readFile(effects).steps.at(-1)?.name,
      });
    }

    return undefined;
  });

  await runAudit(effects, SESSION, async (session) => {
    session.startStep('Review')();
  });

  expect(seen).toEqual([{isRemoved: false, step: 'Posting result'}]);
  expect(effects.runs.map(argvOf)).toContainEqual(['rm', '-f', FILE]);
});

test.each([
  ['parks', new AuditStop('parked', 'a finding stands'), 3],
  [
    'stops at a usage limit',
    new AuditStop('interrupted', 'the distiller hit a rate limit'),
    4,
  ],
  ['breaks', new Error('the driver broke'), 1],
])(
  'an audit that %s removes its file as a clean one does, and a step still open writes it no more',
  async (_ending, error, exitCode) => {
    const effects = passingEffects();

    let endLate: (() => void) | undefined;

    await expect(
      runAudit(effects, SESSION, async (session) => {
        endLate = session.startStep('Review');

        throw error;
      })
    ).resolves.toBe(exitCode);

    expect(effects.runs.map(argvOf)).toContainEqual(['rm', '-f', FILE]);

    const written = effects.files.get(FILE);

    effects.advance(60 * 60_000);
    endLate?.();

    expect(effects.files.get(FILE)).toBe(written);
  }
);

test('a file that cannot be written or removed leaves the audit as it is', async () => {
  const effects = passingEffects((call) => {
    if (argvOf(call).includes(FILE)) throw new Error('no such command');

    return undefined;
  });
  const write = effects.writeFile;

  effects.writeFile = (file, text) => {
    if (file === FILE) throw new Error('no space left on device');

    write(file, text);
  };

  await expect(
    runAudit(effects, SESSION, async (session) => {
      session.startStep('Review')();
    })
  ).resolves.toBe(0);
  expect(output.stdout).toContain('audit clean');
});

test('an audit that cannot record how it stopped still removes its file and writes it no more', async () => {
  const effects = passingEffects();
  const append = effects.appendFile;

  effects.appendFile = (file, text) => {
    if (text.includes('"kind":"stop"')) {
      throw new Error('no space left on device');
    }

    append(file, text);
  };

  await expect(
    runAudit(effects, SESSION, async (session) => {
      session.startStep('Review');

      throw new Error('the driver broke');
    })
  ).rejects.toThrow('no space left on device');

  expect(effects.runs.map(argvOf)).toContainEqual(['rm', '-f', FILE]);

  const written = effects.files.get(FILE);

  effects.advance(60 * 60_000);

  expect(effects.files.get(FILE)).toBe(written);
});

test.each([undefined, '', '../../protected/audit/record'])(
  'an audit whose session id is %j writes no file',
  async (sessionId) => {
    const effects = passingEffects();

    await runAudit(effects, {...OPTIONS, sessionId}, async (session) => {
      session.startStep('Review');
    });

    expect(
      [...effects.files.keys()].filter((file) => file.includes('progress'))
    ).toEqual([]);
  }
);
