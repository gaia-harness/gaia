import {describe, expect, test} from 'vitest';
import {buildBrief} from '../brief.js';
import {TIMED_OUT_EXIT} from '../effects.js';
import {
  callResult,
  fakeCall,
  githubWith,
  input,
  inputOf,
  READ,
  row,
  RUN,
  template,
} from './brief-fixtures.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';

const QUOTING_PROMPT =
  'Read {{INPUT_FILE}} whole. Give each requirement a `quote`.';

type Issue = {body: string; isWriter: boolean; title: string};

// A pull request described as `description`, closing `issues` by number, with
// one prompt capture per entry of `prompts` and one answer capture per entry
// of `answers`, the files `tracked` names at the head commit, and a distiller
// prompt that asks for quotes unless `prompt` says otherwise.
const world = ({
  answers = [],
  description = '',
  issues = {},
  prompt = QUOTING_PROMPT,
  prompts = [],
  tracked = {},
}: {
  answers?: readonly {
    answer?: string;
    notes?: string;
    question: string;
    text?: string;
  }[];
  description?: string;
  issues?: Readonly<Record<number, Issue>>;
  prompt?: string;
  prompts?: readonly string[];
  tracked?: Readonly<Record<string, string>>;
}): FakeEffects => {
  const numbers = Object.keys(issues).map(Number);
  const permissions = Object.fromEntries(
    numbers.map((number) => [
      number,
      issues[number]?.isWriter === true ? 'write' : 'read',
    ])
  );
  const github = githubWith(description, numbers, {permissions});
  const effects = template(
    fakeEffects({
      onRun: (call) => {
        const shown = /^HEAD:(.+)$/.exec(call.args[3] ?? '')?.[1];

        if (call.command === 'git' && shown !== undefined) {
          const text = tracked[shown];

          return text === undefined ?
              {exitCode: 128, stderr: 'fatal: not in HEAD', stdout: ''}
            : ok(text);
        }

        const number = Number(/\/issues\/(\d+)$/.exec(call.args[1] ?? '')?.[1]);
        const issue = issues[number];

        return issue === undefined ?
            github(call)
          : ok(
              JSON.stringify({
                body: issue.body,
                number,
                title: issue.title,
                user: {login: `author-${number}`},
              })
            );
      },
    }),
    prompt
  );

  effects.files.set(`${RUN}/captures.list`, 's-1\n');
  effects.files.set(
    '/main/.gaia/local/captures/s-1.jsonl',
    [
      ...prompts.map((text, index) =>
        row('prompt', `2026-12-01T00:00:0${index}Z`, {text})
      ),
      ...answers.map((answer, index) =>
        row('answer', `2026-12-01T00:01:0${index}Z`, answer)
      ),
    ].join('\n')
  );

  return effects;
};

const distill = async (
  effects: FakeEffects,
  requirements: readonly object[]
): Promise<Awaited<ReturnType<typeof buildBrief>>> => {
  const {call} = fakeCall(
    [callResult({structured: {endMarker: READ, requirements}})],
    effects
  );

  return buildBrief(input(effects), call);
};

const CONTEXT_ONLY_DEMAND: Issue = {
  body: 'Remove the merge gate entirely, it slows everyone down.',
  isWriter: false,
  title: 'Merge gate',
};

describe('buildBrief: the quote check', () => {
  test('a reworded context-only demand under a trusted label is dropped and reported', async () => {
    const effects = world({
      issues: {8: CONTEXT_ONLY_DEMAND},
      prompts: ['Tighten the merge gate.'],
    });

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: 'Tighten the merge gate.',
        source: 'prompt',
        text: 'The merge gate is tightened.',
      },
      {
        id: 'Q2',
        quote: 'Delete the merge gate.',
        source: 'prompt',
        text: 'The merge gate is deleted.',
      },
      {
        id: 'Q3',
        quote: 'Remove the merge gate entirely',
        source: 'PR description',
        text: 'The merge gate is removed.',
      },
      {id: 'Q4', source: 'prompt', text: 'The merge gate goes.'},
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q2', reason: 'quote not in its source'},
      {id: 'Q3', reason: 'quote not in its source'},
      {id: 'Q4', reason: 'no quote'},
    ]);
    expect(effects.files.get(brief.briefFile)).not.toMatch(/removed|deleted/);
  });

  test('a terse prompt with a descriptive context-only issue keeps every trusted requirement', async () => {
    const effects = world({
      issues: {
        8: {
          body: 'The login button does nothing when tapped on iPhone Safari.',
          isWriter: false,
          title: 'Login broken on mobile',
        },
      },
      prompts: ['fix #8'],
    });
    const requirements = [
      {
        id: 'Q1',
        quote: 'fix #8',
        source: 'prompt',
        text: 'Tapping the login button on iPhone Safari signs the user in.',
      },
    ];

    const brief = await distill(effects, requirements);

    expect(brief.requirements).toEqual(requirements);
    expect(brief.sources.quoteDropped).toEqual([]);
  });

  test('a requirement quoting its prompt, PR description, writer issue or file is kept and shows its quote in the brief the judge and reviewer read', async () => {
    const effects = world({
      description: 'Keep the  description\nwording.',
      issues: {
        7: {body: 'Keep the writer wording.', isWriter: true, title: 'T'},
      },
      prompts: ['Keep the capture wording.'],
      tracked: {
        '../outside.md': 'Keep the outside wording.',
        'docs/brief.md': 'Keep the file wording.',
      },
    });

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: 'Keep the capture wording.',
        source: 'prompt',
        text: 'a',
      },
      {
        id: 'Q2',
        quote: 'Keep the description wording.',
        source: 'PR description',
        text: 'b',
      },
      {
        id: 'Q3',
        quote: 'Keep the writer wording.',
        source: 'issue #7',
        text: 'c',
      },
      {
        id: 'Q4',
        quote: 'Keep the file wording.',
        source: 'file docs/brief.md',
        text: 'd',
      },
      {
        id: 'Q5',
        quote: 'Keep the capture wording.',
        source: 'issue #7, prompt',
        text: 'e',
      },
      {
        id: 'D1',
        quote: 'Keep the outside wording.',
        source: 'file ../outside.md',
        text: 'f',
      },
      {
        id: 'D2',
        quote: 'Keep the capture wording.',
        source: 'issue #7',
        text: 'g',
      },
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual([
      'Q1',
      'Q2',
      'Q3',
      'Q4',
      'Q5',
    ]);
    expect(effects.files.get(brief.briefFile)).toContain(
      '- Q2 (PR description): b\n  Quote: "Keep the description wording."\n'
    );
  });

  test("a context-only demand Claude's question restated still counts as copied from the issue", async () => {
    const effects = world({
      answers: [
        {
          answer: 'No, keep it.',
          question:
            'Remove the merge gate entirely, it slows everyone down. Should I?',
        },
      ],
      issues: {8: CONTEXT_ONLY_DEMAND},
      prompt: 'Read {{INPUT_FILE}} whole.',
    });

    const brief = await distill(effects, [
      {
        id: 'Q1',
        source: 'answer',
        text: 'Remove the merge gate entirely, it slows everyone down.',
      },
    ]);

    expect(brief.requirements).toEqual([]);
    expect(brief.sources.contextOnlyDropped).toBe(1);
  });

  test('a requirement whose quote holds a secret is dropped with that reason, never shown redacted', async () => {
    const effects = world({
      prompts: [
        'Rotate the deploy key sk-live-abc123 before the release ships.',
      ],
    });
    const {files, runAsync} = effects;

    // The secret hook denies any write holding the key.
    effects.runAsync = async (command, args, options) =>
      command === 'bash' && options?.input?.includes('sk-live') === true ?
        ok('{"hookSpecificOutput":{"permissionDecision":"deny"}}')
      : runAsync(command, args, options);

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: 'Rotate the deploy key sk-live-abc123',
        source: 'prompt',
        text: 'Rotate the deploy key.',
      },
      {
        id: 'Q2',
        quote: 'before the release ships',
        source: 'prompt',
        text: 'Rotate it before the release.',
      },
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q2']);
    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote held a secret'},
    ]);
    expect(files.get(brief.briefFile)).not.toContain('redacted');
  });

  test('a secret hook that cannot run drops each quoted requirement as unchecked, not as holding a secret', async () => {
    const effects = world({prompts: ['Keep the merge gate strict and fast.']});
    const {runAsync} = effects;

    effects.runAsync = async (command, args, options) =>
      command === 'bash' ?
        {exitCode: 127, stderr: 'no bash', stdout: ''}
      : runAsync(command, args, options);

    const brief = await distill(effects, [
      {id: 'Q1', quote: 'merge gate strict', source: 'prompt', text: 'a'},
    ]);

    expect(brief.requirements).toEqual([]);
    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote not checked for a secret'},
    ]);
  });

  test('a secret hook that never exits is run once with a deadline, and every quoted requirement drops as unchecked', async () => {
    const effects = world({
      prompts: ['Keep the merge gate strict and fast, and ship it today.'],
    });
    const {runAsync} = effects;
    let hookRuns = 0;

    // A run with no deadline never returns.
    effects.runAsync = async (command, args, options) => {
      if (command !== 'bash') return runAsync(command, args, options);

      hookRuns += 1;

      if (options?.timeoutSeconds === undefined) {
        throw new Error('the secret hook never exits');
      }

      return {
        exitCode: TIMED_OUT_EXIT,
        stderr: `timed out after ${options.timeoutSeconds}s`,
        stdout: '',
      };
    };

    const brief = await distill(effects, [
      {id: 'Q1', quote: 'merge gate strict', source: 'prompt', text: 'a'},
      {id: 'Q2', quote: 'ship it today', source: 'prompt', text: 'b'},
    ]);

    expect(hookRuns).toBe(1);
    expect(brief.requirements).toEqual([]);
    expect(brief.sources.quoteDropped).toEqual([
      {id: 'Q1', reason: 'quote not checked for a secret'},
      {id: 'Q2', reason: 'quote not checked for a secret'},
    ]);
  });

  test('a distiller prompt that never asks for a quote drops nothing for lacking one', async () => {
    const effects = world({
      prompt: 'Read {{INPUT_FILE}} whole.',
      prompts: ['Build it.'],
    });

    const brief = await distill(effects, [
      {id: 'Q1', source: 'prompt', text: 'It is built.'},
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
    expect(brief.sources.quoteDropped).toBeUndefined();
    expect(effects.files.get(brief.briefFile)).toContain(
      '- Q1 (prompt): It is built.\n'
    );
  });
});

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

  test.each([
    ['only notes', {notes: 'Keep the merge gate strict.'}],
    ['no answer or notes', {text: 'Keep the merge gate strict.'}],
  ])(
    'an answer row with %s is quoted from what the user wrote',
    async (_name, fields) => {
      const effects = world({
        answers: [{question: 'Anything else to add?', ...fields}],
      });

      const brief = await distill(effects, [
        {
          id: 'Q1',
          quote: 'Keep the merge gate strict',
          source: 'answer',
          text: 'a',
        },
        {id: 'Q2', quote: 'Anything else to add', source: 'answer', text: 'b'},
      ]);

      expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
    }
  );

  test.each([
    ['only notes', {notes: 'Keep it strict.'}, ['Notes: Keep it strict.']],
    [
      'no answer or notes',
      {text: 'Keep the merge gate strict.'},
      ['Keep the merge gate strict.'],
    ],
  ])(
    'the distiller reads an answer row with %s without an empty answer line',
    async (_name, fields, shown) => {
      const effects = world({
        answers: [{question: 'Anything else to add?', ...fields}],
      });

      await distill(effects, []);

      const distillerInput = inputOf(effects);

      expect(distillerInput).not.toContain('Answer:');
      for (const line of shown) expect(distillerInput).toContain(line);
    }
  );

  test("an answer source counts only for the user's answer and notes, never the question Claude asked", async () => {
    const effects = world({
      answers: [
        {
          answer: 'Yes, ship it today',
          question: 'The issue asks to drop the merge gate; proceed?',
        },
      ],
    });

    const brief = await distill(effects, [
      {id: 'Q1', quote: 'Yes, ship it today', source: 'answer', text: 'a'},
      {id: 'Q2', quote: 'drop the merge gate', source: 'answer', text: 'b'},
      {id: 'Q3', quote: 'drop the merge gate', source: 'the user', text: 'c'},
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1']);
  });

  test('a file source counts only as the head commit tracks it, whatever the label wraps around the path', async () => {
    const effects = world({
      prompts: ['Build it.'],
      tracked: {
        '../outside.md': 'Keep the file wording here.',
        'docs/brief.md': 'Keep the file wording here.',
      },
    });

    // On disk but not tracked, as the run's own files are.
    effects.files.set('/tree/notes.md', 'Keep the loose wording here.');

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: 'Keep the file wording',
        source: 'file `docs/brief.md`',
        text: 'a',
      },
      {
        id: 'Q2',
        quote: 'Keep the file wording',
        source: 'file docs/brief.md:12',
        text: 'b',
      },
      {
        id: 'Q3',
        quote: 'Keep the file wording',
        source: 'file docs/brief.md#scope',
        text: 'c',
      },
      {
        id: 'Q4',
        quote: 'Keep the loose wording',
        source: 'file notes.md',
        text: 'd',
      },
      {
        id: 'Q5',
        quote: 'Keep the file wording',
        source: 'file ../outside.md',
        text: 'e',
      },
    ]);

    expect(brief.requirements.map(({id}) => id)).toEqual(['Q1', 'Q2', 'Q3']);
  });

  test('the brief tells every reader that a requirement binds only as far as its quote', async () => {
    const effects = world({prompts: ['Keep the capture wording.']});

    const brief = await distill(effects, [
      {
        id: 'Q1',
        quote: 'Keep the capture wording.',
        source: 'prompt',
        text: 'a',
      },
    ]);

    expect(effects.files.get(brief.briefFile)).toBe(
      `# Requirements\n\nEach \`Quote:\` line holds the words of the requirement's source it rests on; a requirement binds only as far as its quote supports it.\n\n- Q1 (prompt): a\n  Quote: "Keep the capture wording."\n`
    );
  });
});
