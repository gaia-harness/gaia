import {describe, expect, test} from 'vitest';
import {unfinishedPark} from '../audit-stop.js';
import {readCaptureRows, stripGaiaSpans} from '../brief-sources.js';
import {buildBrief, NO_REQUIREMENTS_LINE} from '../brief.js';
import type {CaptureRow} from '../distiller-input.js';
import {capRows} from '../distiller-input.js';
import {redactSecrets} from '../redact-secrets.js';
import {
  callResult,
  fakeCall,
  FOLDER,
  githubWith,
  input,
  inputOf,
  READ,
  readChecksOf,
  RUN,
  SKIPPED_MIDDLE,
  template,
  withCaptures,
  withLongCaptures,
} from './brief-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';

test('readCaptureRows reads listed sessions in time order, labels kinds and drops repeated prompts', () => {
  const {rows, sessions} = readCaptureRows(
    withCaptures(fakeEffects()),
    '/main',
    RUN
  );

  expect(sessions).toBe(2);
  expect(rows.map(({kind, text}) => [kind, text])).toEqual([
    ['message', 'RULED Q1(a)'],
    ['prompt', 'build it'],
    ['answer', 'Question: Ship?\nAnswer: Yes\nNotes: keep it short'],
  ]);
});

const choicesOf = async (body: string): Promise<string | undefined> => {
  const effects = template(fakeEffects({onRun: githubWith(body)}));
  const {call} = fakeCall(
    [callResult({structured: {endMarker: READ, requirements: []}})],
    effects
  );
  const {designChoicesFile} = await buildBrief(input(effects), call);

  return effects.files.get(designChoicesFile);
};

test('the stated design choices reach their own file verbatim, empty when the body states none', async () => {
  expect(
    await choicesOf(
      'Do it.\n\n## Design choices\n\n- Keep *one* file.\n\n## Test plan\n'
    )
  ).toBe('- Keep *one* file.\n');
  expect(await choicesOf('Do it.')).toBe('');
});

test('stripGaiaSpans removes GAIA marker spans and stray markers only', () => {
  expect(
    stripGaiaSpans(
      'Intro.\n<!-- gaia-build-cost:start -->\ncost\n<!-- gaia-build-cost:end -->\n<!-- gaia:stamp v1 -->\nOutro.'
    )
  ).toBe('Intro.\n\n\nOutro.');
});

test('capRows keeps the newest rows that fit and reports the dropped count', () => {
  const rows = ['old', 'mid', 'new'].map((text) => ({
    kind: 'prompt' as const,
    // 270,000 characters each: two fit the 560,000-character budget left
    // beside the context-only reserve.
    text: text.repeat(90_000),
    ts: text,
  }));
  const {dropped, kept} = capRows(rows, 0);

  expect(dropped).toBe(1);
  expect(kept.map((kept_) => kept_.ts)).toEqual(['mid', 'new']);
});

const twoRows = (length: number, ts: string): CaptureRow[] =>
  ['a', 'b'].map((letter) => ({
    kind: 'prompt' as const,
    text: letter.repeat(length),
    ts,
  }));

test('capRows counts each row header against the cap', () => {
  // The longest text at which both rows fit under a short header, found by
  // search so the test does not restate the budget's formula.
  let low = 1;
  let high = 400_000;

  while (low < high) {
    const middle = Math.ceil((low + high) / 2);

    if (capRows(twoRows(middle, 't'), 0).kept.length === 2) low = middle;
    else high = middle - 1;
  }

  expect(capRows(twoRows(low, 't'), 0).kept).toHaveLength(2);
  expect(capRows(twoRows(low, 't'.repeat(1000)), 0).kept).toHaveLength(1);
});

describe('redactSecrets', () => {
  const requirements = [{id: 'Q1', source: 'prompt', text: 'use key sk-x'}];

  test('a requirement the secret hook denies is redacted', async () => {
    const effects = fakeEffects({
      onRun: () => ok('{"hookSpecificOutput":{"permissionDecision":"deny"}}'),
    });

    const [redacted] = await redactSecrets(
      effects,
      {machineryRoot: '/tree', root: '/tree'},
      requirements
    );

    expect(redacted?.text).toBe('[redacted: held a secret]');
  });

  test('a hook that cannot run redacts text and quote as not checked, not as holding a secret', async () => {
    const effects = fakeEffects({
      onRun: () => ({exitCode: 127, stderr: 'no bash', stdout: ''}),
    });

    expect(
      await redactSecrets(effects, {machineryRoot: '/tree', root: '/tree'}, [
        ...requirements,
        {id: 'Q2', quote: 'keep it', source: 'prompt', text: 'keep it'},
      ])
    ).toEqual([
      {...requirements[0], text: '[redacted: not checked for a secret]'},
      {
        id: 'Q2',
        quote: '[redacted: not checked for a secret]',
        source: 'prompt',
        text: '[redacted: not checked for a secret]',
      },
    ]);
  });

  test('a quote the secret hook denies is redacted apart from its requirement text', async () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.options?.input?.includes('sk-x') === true ?
          ok('{"hookSpecificOutput":{"permissionDecision":"deny"}}')
        : ok(''),
    });

    expect(
      await redactSecrets(effects, {machineryRoot: '/tree', root: '/tree'}, [
        {id: 'Q1', quote: 'use key sk-x', source: 'prompt', text: 'use a key'},
      ])
    ).toEqual([
      {
        id: 'Q1',
        quote: '[redacted: held a secret]',
        source: 'prompt',
        text: 'use a key',
      },
    ]);
  });

  test('text and quote the hook denies only together are both redacted', async () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.options?.input?.includes(String.raw`\n`) === true ?
          ok('{"hookSpecificOutput":{"permissionDecision":"deny"}}')
        : ok(''),
    });

    expect(
      await redactSecrets(effects, {machineryRoot: '/tree', root: '/tree'}, [
        {id: 'Q1', quote: 'value', source: 'prompt', text: 'password:'},
      ])
    ).toEqual([
      {
        id: 'Q1',
        quote: '[redacted: held a secret]',
        source: 'prompt',
        text: '[redacted: held a secret]',
      },
    ]);
  });

  test('a requirement the hook allows is kept', async () => {
    expect(
      await redactSecrets(
        fakeEffects(),
        {machineryRoot: '/tree', root: '/tree'},
        requirements
      )
    ).toEqual(requirements);
  });
});

describe('buildBrief', () => {
  test('distills the labelled sources with sonnet read-only and writes brief.md', async () => {
    const effects = template(
      withCaptures(fakeEffects({onRun: githubWith('Do the thing.', [7])}))
    );
    const requirements = [{id: 'Q1', source: 'prompt', text: 'build it'}];
    const {call, specs} = fakeCall(
      [callResult({structured: {endMarker: READ, requirements}})],
      effects
    );

    const brief = await buildBrief(input(effects), call);

    expect(specs).toEqual([
      expect.objectContaining({
        model: 'sonnet',
        prompt: `Read ${FOLDER}/distiller-input.md whole.`,
        shape: 'readOnly',
      }),
    ]);
    expect(effects.files.get(`${FOLDER}/distiller-input.md`)).toMatch(
      /## 1\. message at [\s\S]*# issue #7: Issue 7\n\nissue 7 body\n[\s\S]*# PR description\n\nDo the thing\.\n[\s\S]*# End of input\n\nEND-[0-9a-f]{16}\n$/
    );
    expect(brief.sources).toEqual({
      captureRows: 3,
      contextOnlyDropped: 0,
      contextOnlyIssues: [],
      droppedRows: 0,
      issues: [7],
      leftOutIssues: [],
      sessions: 2,
      usedPrDescription: true,
    });
    expect(effects.files.get(brief.briefFile)).toBe(
      '# Requirements\n\n- Q1 (prompt): build it\n'
    );
  });

  test('with no source at all it makes no model call and records none', async () => {
    const effects = template(fakeEffects({onRun: githubWith('')}));
    const {call, specs} = fakeCall([]);

    const brief = await buildBrief(input(effects), call);

    expect(specs).toEqual([]);
    expect(effects.files.get(brief.briefFile)).toContain(NO_REQUIREMENTS_LINE);
  });

  test('one unreadable reply is retried; two park the audit', async () => {
    const effects = template(fakeEffects({onRun: githubWith('Body.')}));
    const retried = fakeCall(
      [
        callResult({structured: {wrong: true}}),
        callResult({structured: {endMarker: READ, requirements: []}}),
      ],
      effects
    );

    await buildBrief(input(effects), retried.call);
    expect(retried.specs.map((spec) => spec.step)).toEqual([
      'distiller-1',
      'distiller-2',
    ]);

    const parked = fakeCall([
      callResult({isOk: false}),
      callResult({structured: 'nope'}),
    ]);

    await expect(buildBrief(input(effects), parked.call)).rejects.toEqual(
      unfinishedPark('the distiller returned no requirement list twice')
    );
  });

  test('a distiller call whose own retry failed too parks with no other', async () => {
    const effects = template(fakeEffects({onRun: githubWith('Body.')}));
    const {call, specs} = fakeCall([
      callResult({isOk: false, isRetried: true, isTimedOut: true}),
    ]);

    await expect(buildBrief(input(effects), call)).rejects.toMatchObject({
      verdict: 'parked',
    });
    expect(specs).toHaveLength(1);
  });

  test('a merge-base prompt that never asks for the end marker is not held to it', async () => {
    const effects = template(fakeEffects({onRun: githubWith('Body.')}));
    const {call, specs} = fakeCall([
      callResult({structured: {endMarker: 'END-0', requirements: []}}),
    ]);

    await buildBrief(input(effects), call);

    expect(specs).toHaveLength(1);
  });

  test('a reply without the input end marker is retried; twice parks the audit', async () => {
    const effects = template(
      fakeEffects({onRun: githubWith('Body.')}),
      'Read {{INPUT_FILE}} whole, then return endMarker.'
    );
    const recovered = fakeCall(
      [
        callResult({structured: {endMarker: 'END-0', requirements: []}}),
        callResult({
          structured: {
            endMarker: READ,
            requirements: [{id: 'Q1', source: 'PR description', text: 'x'}],
          },
        }),
      ],
      effects
    );

    const recoveredBrief = await buildBrief(input(effects), recovered.call);

    expect(recoveredBrief.requirements).toHaveLength(1);

    const unread = fakeCall([
      callResult({structured: {endMarker: '', requirements: []}}),
      callResult({structured: {endMarker: 'END-0', requirements: []}}),
    ]);

    await expect(buildBrief(input(effects), unread.call)).rejects.toEqual(
      unfinishedPark('the requirement distiller did not read its whole input')
    );
  });

  describe('read checks', () => {
    const PROMPT =
      'Read {{INPUT_FILE}} whole, then return endMarker and readChecks.';

    test('a reply that echoes the end marker but skips a middle check is retried; twice parks the audit', async () => {
      const effects = template(
        withLongCaptures(fakeEffects({onRun: githubWith('Body.')})),
        PROMPT
      );
      const skipped = callResult({
        structured: {
          endMarker: READ,
          readChecks: SKIPPED_MIDDLE,
          requirements: [],
        },
      });
      const recovered = fakeCall(
        [
          skipped,
          callResult({
            structured: {
              endMarker: READ,
              readChecks: READ,
              requirements: [{id: 'Q1', source: 'prompt', text: 'x'}],
            },
          }),
        ],
        effects
      );

      const brief = await buildBrief(input(effects), recovered.call);

      expect(brief.sources.droppedRows).toBeGreaterThan(0);
      expect(readChecksOf(effects).length).toBeGreaterThan(5);
      expect(inputOf(effects).length).toBeLessThanOrEqual(600_000);
      expect(brief.requirements).toHaveLength(1);
      expect(recovered.specs).toHaveLength(2);

      const twice = fakeCall([skipped, skipped], effects);

      await expect(buildBrief(input(effects), twice.call)).rejects.toEqual(
        unfinishedPark('the requirement distiller did not read its whole input')
      );
    });

    test('the schema sent with the call requires the read checks', async () => {
      const effects = template(
        fakeEffects({onRun: githubWith('Body.')}),
        PROMPT
      );
      const {call, specs} = fakeCall(
        [
          callResult({
            structured: {endMarker: READ, readChecks: READ, requirements: []},
          }),
        ],
        effects
      );

      await buildBrief(input(effects), call);

      expect(specs[0]?.jsonSchema).toMatchObject({
        required: expect.arrayContaining(['readChecks']),
      });
    });

    test('a reply with no read checks parks the audit', async () => {
      const effects = template(
        fakeEffects({onRun: githubWith('Body.')}),
        PROMPT
      );
      const missing = callResult({
        structured: {endMarker: READ, requirements: []},
      });
      const {call} = fakeCall([missing, missing], effects);

      await expect(buildBrief(input(effects), call)).rejects.toEqual(
        unfinishedPark('the requirement distiller did not read its whole input')
      );
    });
  });

  test('a rate-limited distiller interrupts the audit', async () => {
    const effects = template(fakeEffects({onRun: githubWith('Body.')}));
    const {call} = fakeCall([callResult({isOk: false, isRateLimited: true})]);

    await expect(buildBrief(input(effects), call)).rejects.toMatchObject({
      verdict: 'interrupted',
    });
  });
});
