import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import {capRows, renderDistillerInput} from '../distiller-input.js';
import type {CaptureRow} from '../distiller-input.js';

const PROMPT_FILE = new URL(
  '../../../../audit/prompts/distiller.md',
  import.meta.url
);

// One Read call returns at most this many lines, and about 100,000 characters.
const PAGE_LINES = 2000;
const PAGE_CHARACTERS = 100_000;

const rowOf = (text: string, ts = '2026-12-01T00:00:00Z'): CaptureRow => ({
  kind: 'prompt',
  text,
  ts,
});

/** The longest run of the input with no read check in it. */
const longestUnchecked = (
  text: string
): {characters: number; lines: number} => {
  const stretches = text.split(/^READ-CHECK-.*$/mu);

  return {
    characters: Math.max(...stretches.map((stretch) => stretch.length)),
    lines: Math.max(...stretches.map((stretch) => stretch.split('\n').length)),
  };
};

describe('renderDistillerInput', () => {
  test.each([
    ['many very short lines', 'short\n'.repeat(5000)],
    ['one line longer than a page', 'x'.repeat(250_000)],
  ])('no Read page goes without a read check: %s', (_kind, text) => {
    const input = renderDistillerInput(
      [rowOf(text)],
      {description: text, issues: []},
      0
    );
    const longest = longestUnchecked(input.text);

    expect(longest.lines).toBeLessThan(PAGE_LINES);
    expect(longest.characters).toBeLessThan(PAGE_CHARACTERS);
  });

  test.each([
    ['very short lines', 'a\n'.repeat(50_000)],
    ['one very long line', 'x'.repeat(100_000)],
  ])('the capped input fits with its read checks: %s', (_kind, text) => {
    const context = {description: '', issues: []};
    const rows = Array.from({length: 10}, (_, index) =>
      rowOf(text, String(index))
    );
    const fixed = renderDistillerInput([], context, 0).text.length;
    const {dropped, kept} = capRows(rows, fixed);

    expect(dropped).toBeGreaterThan(0);
    expect(
      renderDistillerInput(kept, context, dropped).text.length
    ).toBeLessThanOrEqual(600_000);
  });
});

// The driver enforces each only when the prompt names it.
test('the shipped distiller prompt asks for the end marker and the read checks', () => {
  const prompt = readFileSync(PROMPT_FILE, 'utf8');

  expect(prompt).toContain('endMarker');
  expect(prompt).toContain('readChecks');
});
