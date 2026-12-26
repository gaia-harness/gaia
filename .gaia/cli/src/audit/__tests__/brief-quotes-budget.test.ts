import {describe, expect, test} from 'vitest';
import {distill, inputOf, world} from './brief-fixtures.js';
import type {Issue} from './brief-fixtures.js';
import type {FakeEffects} from './fake-effects.js';

const largeIssue = (number: number): Issue => ({
  body: `${number} ${'context '.repeat(30_000)}`,
  isWriter: false,
  title: `Context ${number}`,
});

const captureSection = (effects: FakeEffects): string =>
  (inputOf(effects).split('\n# ', 1).at(0) ?? '').replaceAll(
    /READ-CHECK-\d+-[\da-f]+/g,
    'READ-CHECK'
  );

describe('buildBrief: context-only issue text and the capture budget', () => {
  // Forty prompts of about 20,000 characters: more than the cap holds.
  const prompts = Array.from(
    {length: 40},
    (_, index) => `${index} ${'word '.repeat(4000)}`
  );
  test('several large context-only bodies leave the capture rows byte-identical and share the reserve', async () => {
    const without = world({prompts});
    const withIssues = world({
      issues: {8: largeIssue(8), 9: largeIssue(9), 10: largeIssue(10)},
      prompts,
    });

    const plain = await distill(without, []);
    const crowded = await distill(withIssues, []);

    expect(plain.sources.droppedRows).toBeGreaterThan(0);
    expect(crowded.sources.droppedRows).toBe(plain.sources.droppedRows);
    expect(crowded.sources.captureRows).toBe(plain.sources.captureRows);
    expect(captureSection(withIssues)).toBe(captureSection(without));
    expect(inputOf(withIssues).length).toBeLessThanOrEqual(600_000);
    expect(inputOf(withIssues)).toMatch(
      /> \(\d+ UTF-16 code units of this issue were left out to fit the input cap\.\)/
    );
    expect(inputOf(withIssues)).toContain(
      '(2 context-only issues were left out to fit the input cap.)'
    );
    expect(crowded.sources.contextOnlyIssues).toEqual([8, 9, 10]);
  });

  test('the cut note counts the UTF-16 code units left out, as the input cap does, and names that unit', async () => {
    // Each emoji is one grapheme but two UTF-16 code units.
    const body = '\u{1F600}'.repeat(60_000);
    const effects = world({
      issues: {8: {body, isWriter: false, title: 'Context 8'}},
      prompts: ['Keep the merge gate strict.'],
    });

    await distill(effects, []);

    const distillerInput = inputOf(effects);
    const leftOut = Number(
      /> \((\d+) UTF-16 code units of this issue were left out/.exec(
        distillerInput
      )?.[1]
    );
    const kept = distillerInput.match(/\u{1F600}/gu)?.length ?? 0;

    expect(kept).toBeGreaterThan(0);
    expect(kept * 2 + leftOut).toBe(body.length);
  });

  test('many context-only issues past the reserve add nothing past it in total, and the left-out ones are still listed', async () => {
    const small = Object.fromEntries(
      Array.from({length: 100}, (_, index) => [
        index + 9,
        {body: 'context', isWriter: false, title: 'x'.repeat(250)},
      ])
    );
    const without = world({prompts});
    const withIssues = world({issues: {8: largeIssue(8), ...small}, prompts});

    await distill(without, []);
    const crowded = await distill(withIssues, []);

    // The context-only reserve: 10,000 tokens at four characters each.
    expect(
      inputOf(withIssues).length - inputOf(without).length
    ).toBeLessThanOrEqual(40_000);
    expect(inputOf(withIssues)).toContain('# context-only issue #8: Context 8');
    expect(inputOf(withIssues)).toMatch(
      /\(\d+ context-only issues were left out to fit the input cap\.\)/
    );
    expect(crowded.sources.contextOnlyIssues).toHaveLength(101);
  });
});
