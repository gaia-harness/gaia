import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync} from 'node:fs';
import {
  answerFile,
  calibrate,
  calibrationPath,
  checkWording,
  idsOnPage,
  lineOf,
  openWorld,
  pageText,
  setUpCalibration,
} from './calibrate-fixture.js';
import {commitToMain, removeRepo, write} from './sweep-fixture.js';
import type {Chunk, Wording} from './types.js';

// Each test runs all four cases over real repositories.
vi.setConfig({testTimeout: 30_000});

beforeEach(setUpCalibration);

afterEach(removeRepo);

/** A world whose meaning check leaves nine findings to mark. */
const openWithNine = () =>
  openWorld({
    'wording-check': (rows: readonly Wording[]) =>
      checkWording(rows).map((row, index) =>
        /Flow \d\d/.test(rows[index]!.path) ? {...row, verdict: 'reject'} : row
      ),
  });

describe('the page of real findings', () => {
  test('shows 20 of them in context, with nothing unescaped and no advice', async () => {
    await calibrate(openWorld());

    expect(new Set(idsOnPage()).size).toBe(20);

    const page = pageText();

    expect(page).toContain('The line after it.');
    expect(page).toContain('&lt;setup&gt; &amp; wait');
    expect(page).not.toContain('<setup>');
    expect(page).toContain('the order is &lt;implied&gt;');
    expect(page).toContain('It makes Claude run the setup.');
    expect(page).toContain('no recommendation');
    // The box for the answers is a section too, and is not a finding.
    expect(page).toContain("querySelectorAll('section[data-id]').length");
  });

  test('cannot tell brings another finding, and 20 decided ones settle the check', async () => {
    const opened = openWorld();

    await calibrate(opened);

    const first = idsOnPage();
    const file = answerFile(
      first.map((id, index) => `${id} ${index < 3 ? 'cannot tell' : 'keep'}`)
    );

    await expect(
      calibrate(opened, `calibrate --answers ${file}`)
    ).resolves.toBe(0);

    const second = idsOnPage();

    expect(second).toHaveLength(3);
    expect(first).not.toEqual(expect.arrayContaining(second.slice(0, 1)));
    expect(lineOf('word choice, real')).toContain('OPEN');

    answerFile(second.map((id) => `${id} reject`));
    await calibrate(opened, `calibrate --answers ${file}`);

    expect(lineOf('word choice, real')).toContain('PASS');
    expect(lineOf('word choice, real')).toContain('17 of 20');
    expect(lineOf('word choice, real')).toContain('3 marked cannot tell');
    expect(existsSync(calibrationPath('4/tree'))).toBe(false);
  });

  test('an answer to a finding it never showed is refused', async () => {
    const opened = openWorld();

    await calibrate(opened);

    for (const line of ['W999-001 keep', `${idsOnPage()[0] ?? ''} maybe`]) {
      const file = answerFile([line]);

      await expect(
        calibrate(opened, `calibrate --answers ${file}`)
      ).resolves.toBe(2);
    }
  });

  test('no finding to mark settles the check as failed and clears the cases', async () => {
    await calibrate(
      openWorld({
        'wording-check': (rows: readonly Wording[]) =>
          checkWording(rows).map((row) => ({...row, verdict: 'reject'})),
      })
    );

    expect(lineOf('word choice, real')).toContain('FAIL');
    expect(lineOf('word choice, real')).toContain('no findings to decide');
    expect(existsSync(calibrationPath('4/tree'))).toBe(false);
  });

  test('findings all marked cannot tell fail the check, and it says so', async () => {
    const opened = openWithNine();

    await calibrate(opened);

    const file = answerFile(idsOnPage().map((id) => `${id} cannot tell`));

    await calibrate(opened, `calibrate --answers ${file}`);

    expect(lineOf('word choice, real')).toContain('FAIL');
    expect(lineOf('word choice, real')).toContain(
      'every finding was marked cannot tell'
    );
  });

  test('20 or more findings all marked cannot tell are not called fewer than 20', async () => {
    const opened = openWorld();
    let marked = 0;

    await calibrate(opened);

    while (lineOf('word choice, real').includes('OPEN')) {
      const ids = idsOnPage();
      const file = answerFile(ids.map((id) => `${id} cannot tell`));

      marked += ids.length;
      await calibrate(opened, `calibrate --answers ${file}`);
    }

    expect(marked).toBeGreaterThanOrEqual(20);
    expect(lineOf('word choice, real')).toContain('FAIL');
    expect(lineOf('word choice, real')).not.toContain('fewer than 20');
  });

  test('fewer than 20 findings settle the check with what there is, and say so', async () => {
    const opened = openWithNine();

    await calibrate(opened);

    expect(idsOnPage()).toHaveLength(9);

    const file = answerFile(
      idsOnPage().map((id, index) => `${id} ${index < 2 ? 'reject' : 'keep'}`)
    );

    await calibrate(opened, `calibrate --answers ${file}`);

    expect(lineOf('word choice, real')).toContain('FAIL');
    expect(lineOf('word choice, real')).toContain('7 of 9');
    expect(lineOf('word choice, real')).toContain('fewer than 20');
  });
});

test('reads about 24,000 words of prose for wording, and no more', async () => {
  for (let index = 1; index <= 10; index += 1) {
    write(`wiki/flows/Long ${index}.md`, ['word '.repeat(3900)]);
  }

  commitToMain();

  const opened = openWorld();

  await calibrate(opened);

  const words = opened.calls
    .filter(({brief}) => brief === 'wording')
    .flatMap(({rows}) => rows as Chunk[])
    .filter(({path: file}) => file.startsWith('wiki/'))
    .reduce((sum, chunk) => sum + chunk.words, 0);

  expect(words).toBeGreaterThanOrEqual(24_000);
  expect(words).toBeLessThan(28_000);
});
