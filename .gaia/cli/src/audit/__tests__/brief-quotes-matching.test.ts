import {describe, expect, test} from 'vitest';
import {distill, inputOf, world} from './brief-fixtures.js';

describe('buildBrief: what a quote must be and where it may come from', () => {
  test('a quote under three words is kept only when it is the whole source', async () => {
    const effects = world({
      prompts: ['fix #8', 'Keep the merge gate strict and fast.'],
    });

    const brief = await distill(effects, [
      {id: 'Q1', quote: 'fix #8', source: 'prompt', text: 'a'},
      {id: 'Q2', quote: 'the', source: 'prompt', text: 'b'},
      {id: 'Q3', quote: 'merge gate', source: 'prompt', text: 'c'},
      {id: 'Q4', quote: 'merge gate strict', source: 'prompt', text: 'd'},
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1', 'Q4']);
    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q2', reason: 'quote too short'},
      {id: 'Q3', reason: 'quote too short'},
    ]);
  });

  test('a quote must match whole words, though case and typographic quotes and dashes may differ', async () => {
    const effects = world({
      prompts: ['Don\u2019t log the token \u2014 ever, in any build.'],
    });

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: "don't log the token - ever",
        source: 'prompt',
        text: 'a',
      },
      {id: 'Q2', quote: 'on\u2019t log the', source: 'prompt', text: 'b'},
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q2', reason: 'quote not in its source'},
    ]);
  });

  test('a short menu answer can be quoted whole, and a quote in a script without spaces matches its words', async () => {
    const effects = world({
      answers: [{answer: 'Merge it', question: 'Merge now or hold?'}],
      prompts: [
        '\u30ED\u30B0\u30A4\u30F3\u753B\u9762\u306B\u30D1\u30B9\u30EF\u30FC\u30C9\u518D\u8A2D\u5B9A\u30EA\u30F3\u30AF\u3092\u8FFD\u52A0\u3057\u3066\u3002',
      ],
    });

    const brief = await distill(effects, [
      {id: 'Q1', quote: 'Merge it', source: 'answer', text: 'a'},
      {
        id: 'Q2',
        // The middle of the prompt: password reset link, add it.
        quote:
          '\u30D1\u30B9\u30EF\u30FC\u30C9\u518D\u8A2D\u5B9A\u30EA\u30F3\u30AF\u3092\u8FFD\u52A0\u3057\u3066',
        source: 'prompt',
        text: 'b',
      },
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1', 'Q2']);
  });

  test('a quote in a script without spaces matches across the break that splits its long line in the input', async () => {
    // Twenty-four code points, so the input's 1,000-code-point line break
    // falls inside the forty-second copy.
    const sentence =
      '\u30ED\u30B0\u30A4\u30F3\u753B\u9762\u306B\u30D1\u30B9\u30EF\u30FC\u30C9\u518D\u8A2D\u5B9A\u30EA\u30F3\u30AF\u3092\u8FFD\u52A0\u3057\u3066\u3002';
    const breakAt = 1000 % sentence.length;
    // The sentence as the distiller copies it from the input.
    const quote = `${sentence.slice(0, breakAt)}\n${sentence.slice(breakAt)}`;
    const effects = world({prompts: [sentence.repeat(50)]});

    const brief = await distill(effects, [
      {id: 'Q1', quote, source: 'prompt', text: 'a'},
    ]);

    expect(inputOf(effects)).toContain(quote);
    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
  });

  // A line with no whitespace in its first 1,000 code points is cut right after
  // `before`, so the distiller copies the quote with a line break the source
  // lacks.
  test.each([
    [
      'fullwidth punctuation',
      'ログイン画面に，',
      'パスワード再設定リンクを追加して',
    ],
    ['a digit', 'パスワードは8', '文字以上にして'],
    ['a Latin word in Japanese text', 'ログイン画面にGit', 'Hub連携を追加して'],
    ['Thai text with a real space after it', 'กลับบ้าน', 'ก่อนเที่ยง มาเลย'],
  ])(
    'a quote crossing a piece break beside %s is kept',
    async (_name, before, after) => {
      const filler = '。'.repeat(1000 - before.length);
      const quote = `${before}\n${after}`;
      const effects = world({prompts: [`${filler}${before}${after}。`]});

      const brief = await distill(effects, [
        {id: 'Q1', quote, source: 'prompt', text: 'a'},
      ]);

      expect(inputOf(effects)).toContain(quote);
      expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
    }
  );

  test('a quote needing more added spaces than its length allows is not in its source', async () => {
    const effects = world({prompts: ['Keep the merge gate strict and fast.']});

    const brief = await distill(effects, [
      {id: 'Q1', quote: 'kee p the mer ge gate', source: 'prompt', text: 'a'},
    ]);

    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote not in its source'},
    ]);
  });

  test('a quote that splits a source word where the input cannot break its line is not in its source', async () => {
    const effects = world({prompts: ['The fix is nowhere near done.']});

    const brief = await distill(effects, [
      {id: 'Q1', quote: 'fix is now here', source: 'prompt', text: 'a'},
    ]);

    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote not in its source'},
    ]);
  });

  test('a quote crossing piece breaks is counted in the words of its source', async () => {
    // One source word, cut twice in the input, reads as three words.
    const piece = 'x'.repeat(1000);
    const quote = `${piece}\n${piece}\nnames`;
    const effects = world({prompts: [`${piece}${piece}names as typed.`]});

    const brief = await distill(effects, [
      {id: 'Q1', quote, source: 'prompt', text: 'a'},
    ]);

    expect(inputOf(effects)).toContain(quote);
    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote too short'},
    ]);
  });

  test('a quote adding a space less than a piece after a piece break is not in its source', async () => {
    const piece = 'x'.repeat(1000);
    const effects = world({prompts: [`${piece}names as typed.`]});

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: `${piece}\nna mes as typed`,
        source: 'prompt',
        text: 'a',
      },
    ]);

    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote not in its source'},
    ]);
  });

  // The input cuts the source's code points, which folding for the match can
  // change (a halfwidth voiced kana) or split with a space (a spacing
  // diaeresis) and a distiller may compose (an accent typed as its own code
  // point), and a cut can fall inside a character a reader sees as one.
  test.each([
    ['decomposed accents', 'é'.normalize('NFD').repeat(500)],
    ['an accented letter cut in two', `x${'é'.normalize('NFD').repeat(500)}`],
    ['halfwidth voiced kana', 'ｶﾞ'.repeat(500)],
    ['a spacing diaeresis', `${'x'.repeat(10)}¨${'x'.repeat(989)}`],
    ['characters outside the Basic Multilingual Plane', '𠮟'.repeat(1000)],
    ['a joined emoji cut in two', `${'x'.repeat(997)}👨‍👩‍👧`],
  ])(
    'a quote crossing a piece break in a line with %s is kept',
    async (_name, run) => {
      // eslint-disable-next-line @typescript-eslint/no-misused-spread -- the spread splits code points, the unit the input cuts its lines in
      const codePoints = [...`${run}names as typed`];
      const quote = `${codePoints.slice(0, 1000).join('')}\n${codePoints.slice(1000).join('')}`;
      const effects = world({prompts: [`${run}names as typed.`]});

      const brief = await distill(effects, [
        {id: 'Q1', quote, source: 'prompt', text: 'a'},
      ]);

      expect(inputOf(effects)).toContain(quote);
      expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
    }
  );

  test('a quote ends on a word where its source composes a voiced kana', async () => {
    const effects = world({
      prompts: ['データベースのバックアップを毎日実行してください'],
    });

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: 'データベースのバックアップを毎日実行して',
        source: 'prompt',
        text: 'a',
      },
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
  });

  test('a quote ends on a word whose last character joins the space after it into one character', async () => {
    // An Arabic number sign forms one grapheme cluster with the space after
    // it, though the word ends before that space.
    const word = `x${String.fromCodePoint(0x6_00)}`;
    const effects = world({prompts: [`Go now ship ${word} today.`]});

    const brief = await distill(effects, [
      {id: 'Q1', quote: `now ship ${word}`, source: 'prompt', text: 'a'},
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
  });

  test('a quote is counted in the words of its composed source', async () => {
    // Two words; a voiced kana split from its mark would read as a third.
    const effects = world({prompts: ['本当に必要です。']});

    const brief = await distill(effects, [
      {id: 'Q1', quote: '必要です', source: 'prompt', text: 'a'},
    ]);

    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote too short'},
    ]);
  });

  test('a quote matches a source that types its stacked accents in another order', async () => {
    // A circumflex letter then a dot below, where the quote copies the one
    // precomposed letter, whose marks fold in the other order.
    const typed = String.fromCodePoint(0xea, 0x3_23);
    const precomposed = String.fromCodePoint(0x1e_c7);
    const effects = world({prompts: [`Ship vi${typed}t nam support today.`]});

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: `vi${precomposed}t nam support`,
        source: 'prompt',
        text: 'a',
      },
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
  });

  test('a quote adding a space inside what one source character folds to is not in its source', async () => {
    // The ligature folds to two letters, but the input never cuts between them.
    const effects = world({prompts: [`${'x'.repeat(1000)}ﬁnd as typed now`]});

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: `${'x'.repeat(1000)}f ind as typed now`,
        source: 'prompt',
        text: 'a',
      },
    ]);

    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote not in its source'},
    ]);
  });

  test('a quote that starts after a space in a script without spaces still starts on a word', async () => {
    // Joined across the space, the source would read as a different first
    // word, cutting the quote's own first word in two.
    const effects = world({prompts: ['มา กลับบ้านก่อนเที่ยง']});

    const brief = await distill(effects, [
      {id: 'Q1', quote: 'กลับบ้านก่อนเที่ยง', source: 'prompt', text: 'a'},
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
  });
});
