import {describe, expect, test} from 'vitest';
import {buildBrief} from '../brief.js';
import {
  callResult,
  distill,
  fakeCall,
  FOLDER,
  input,
  inputOf,
  row,
  world,
} from './brief-fixtures.js';

const DESCRIPTION = [
  'Saving a draft keeps its title.',
  '',
  '## Design choices',
  '',
  '- Drafts live in local storage.',
  '',
  '## Test plan',
  '',
  'Open a draft twice.',
].join('\n');

const UNQUOTED = 'Read {{INPUT_FILE}} whole.';

const fromDescription = {
  id: 'Q1',
  quote: 'Saving a draft keeps its title.',
  source: 'PR description',
  text: 'A saved draft keeps its title.',
};

const fromPrompt = {
  id: 'Q2',
  quote: 'Let people delete a draft.',
  source: 'prompt',
  text: 'A draft can be deleted.',
};

const idsOf = (brief: Awaited<ReturnType<typeof distill>>): string[] =>
  brief.requirements.map(({id}) => id);

// The described pull request, with one prompt and one relayed message.
const withMessage = (text: string): ReturnType<typeof world> => {
  const effects = world({
    description: DESCRIPTION,
    prompts: ['Let people delete a draft.'],
  });
  const captures = '/main/.gaia/local/captures/s-1.jsonl';

  effects.files.set(
    captures,
    `${effects.files.get(captures)}\n${row('message', '2026-12-01T00:02:00Z', {text})}`
  );

  return effects;
};

describe('buildBrief: what the pull request description may state', () => {
  test.each([
    [
      'a prompt',
      {prompts: ['Let people delete a draft.']},
      {quote: 'Let people delete a draft.', source: 'prompt'},
    ],
    [
      'an answer',
      {answers: [{answer: 'Ask before a delete.', question: 'Confirm?'}]},
      {quote: 'Ask before a delete.', source: 'answer'},
    ],
    [
      'a closing issue',
      {
        issues: {
          7: {body: 'A draft cannot be deleted.', isWriter: true, title: 'T'},
        },
      },
      {quote: 'A draft cannot be deleted.', source: 'issue #7'},
    ],
  ])(
    'it adds no requirement when %s states one',
    async (_name, sources, stated) => {
      const effects = world({description: DESCRIPTION, ...sources});
      const brief = await distill(effects, [
        fromDescription,
        {id: 'Q2', text: 'A draft can be deleted.', ...stated},
      ]);

      expect(idsOf(brief)).toEqual(['Q2']);
      expect(brief.sources.descriptionDropped).toBe(1);
      expect(effects.files.get(brief.briefFile)).not.toContain('title');
    }
  );

  test('it stays a source when nothing else states a requirement', async () => {
    const brief = await distill(
      world({description: DESCRIPTION, prompts: ['go on']}),
      [fromDescription]
    );

    expect(idsOf(brief)).toEqual(['Q1']);
    expect(brief.sources.descriptionDropped).toBe(0);
  });

  test('it adds no requirement when a prompt requirement is dropped for its quote', async () => {
    const brief = await distill(
      world({
        description: DESCRIPTION,
        prompts: ['Let people delete a draft.'],
      }),
      [
        fromDescription,
        {
          id: 'Q2',
          quote: 'Let people remove a draft.',
          source: 'prompt',
          text: 'A draft can be deleted.',
        },
      ]
    );

    expect(idsOf(brief)).toEqual([]);
    expect(brief.sources.descriptionDropped).toBe(1);
  });

  test('a short span of a prompt, which the description also holds, still counts as stated', async () => {
    const brief = await distill(
      world({
        description: `${DESCRIPTION}\nPeople can delete drafts now.`,
        prompts: ['go on and delete drafts'],
      }),
      [
        fromDescription,
        {
          id: 'Q2',
          quote: 'delete drafts',
          source: 'prompt',
          text: 'A draft can be deleted.',
        },
      ]
    );

    expect(idsOf(brief)).toEqual([]);
    expect(brief.sources.descriptionDropped).toBe(1);
  });

  test('a status message that repeats the description does not make it bind', async () => {
    const brief = await distill(withMessage(fromDescription.quote), [
      fromDescription,
      fromPrompt,
    ]);

    expect(idsOf(brief)).toEqual(['Q2']);
  });

  test.each([
    ['the PR description and a message', 'Cap the retry queue at fifty.'],
    ['the relayed message on the PR body', 'Cap the retry queue at fifty.'],
    ['the PR description and a message', fromDescription.quote],
  ])(
    'a requirement labelled "%s" binds only when a message holds its quote: %s',
    async (source, quote) => {
      const stated = 'Cap the retry queue at fifty.';
      const brief = await distill(withMessage(stated), [
        {id: 'Q1', quote, source, text: 'A stated behavior.'},
        fromPrompt,
      ]);

      expect(idsOf(brief)).toEqual(quote === stated ? ['Q1', 'Q2'] : ['Q2']);
    }
  );

  test('a description quote under a person label does not count as stated', async () => {
    const brief = await distill(
      world({description: DESCRIPTION, prompts: ['go on']}),
      [
        fromDescription,
        {
          id: 'Q2',
          quote: 'Open a draft twice.',
          source: 'prompt',
          text: 'A draft opens twice.',
        },
      ]
    );

    expect(idsOf(brief)).toEqual(['Q1']);
  });

  test('a prompt sentence the description repeats is kept under the prompt, whatever its label', async () => {
    const sentence = 'Let people delete a draft.';
    const brief = await distill(
      world({description: sentence, prompts: [sentence, 'Keep its title.']}),
      [
        {
          id: 'Q1',
          quote: sentence,
          source: 'PR description',
          text: 'A draft can be deleted.',
        },
        {
          id: 'Q2',
          quote: 'Keep its title.',
          source: 'prompt',
          text: 'A draft keeps its title.',
        },
      ]
    );

    expect(brief.requirements.map(({id, source}) => [id, source])).toEqual([
      ['Q1', 'prompt'],
      ['Q2', 'prompt'],
    ]);
  });

  test('a sentence the prompt states without its full stop is kept under the prompt', async () => {
    const sentence = 'Let people delete a draft.';
    const brief = await distill(
      world({description: sentence, prompts: ['Let people delete a draft']}),
      [
        {
          id: 'Q1',
          quote: sentence,
          source: 'PR description',
          text: 'A draft can be deleted.',
        },
      ]
    );

    expect(brief.requirements.map(({id, source}) => [id, source])).toEqual([
      ['Q1', 'prompt'],
    ]);
  });

  test.each([
    [
      'holds only some words of the sentence',
      'Fix the retry logic in the client by caching three attempts in local storage.',
      'Fix the retry logic in the client',
      'PR description',
      ['Q2'],
    ],
    [
      'holds only some words of the sentence, under a loose label',
      'Fix the retry logic in the client by caching three attempts in local storage.',
      'Fix the retry logic in the client',
      'the PR description',
      ['Q2'],
    ],
    [
      'is a quote too short under the description',
      'Fix the cost table so it is sorted by date.',
      'cost table',
      'PR description',
      [],
    ],
  ])(
    'a description requirement is not relabelled when the prompt %s',
    async (_name, description, quote, source, kept) => {
      const prompted =
        kept.length === 0 ?
          []
        : [{id: 'Q2', quote, source: 'prompt', text: 'Retries work.'}];
      const brief = await distill(world({description, prompts: [quote]}), [
        {
          id: 'Q1',
          quote,
          source,
          text: 'The client caches retry attempts.',
        },
        ...prompted,
      ]);

      expect(idsOf(brief)).toEqual(kept);
    }
  );

  test('a two-word prompt the distiller labels as the description keeps its full stop and binds', async () => {
    const brief = await distill(
      world({description: DESCRIPTION, prompts: ['Ship both.']}),
      [
        {
          id: 'Q1',
          quote: 'Ship both.',
          source: 'PR description',
          text: 'Both parts ship.',
        },
      ]
    );

    expect(brief.requirements.map(({id, source}) => [id, source])).toEqual([
      ['Q1', 'prompt'],
    ]);
  });

  test('a source naming it beside another counts only when the other one holds the quote', async () => {
    const source = 'prompt, PR description';
    const brief = await distill(
      world({
        description: DESCRIPTION,
        prompts: ['Let people delete a draft.'],
      }),
      [
        {...fromDescription, source},
        {
          id: 'Q2',
          quote: 'Let people delete a draft.',
          source,
          text: 'A draft can be deleted.',
        },
      ]
    );

    expect(idsOf(brief)).toEqual(['Q2']);
  });

  test('a design choice is never a requirement, nor read by the distiller', async () => {
    const effects = world({description: DESCRIPTION});
    const brief = await distill(effects, [
      fromDescription,
      {
        id: 'Q2',
        quote: 'Drafts live in local storage.',
        source: 'PR description',
        text: 'Drafts are kept in local storage.',
      },
    ]);

    expect(idsOf(brief)).toEqual(['Q1']);
    expect(inputOf(effects)).toContain('Saving a draft keeps its title.');
    expect(inputOf(effects)).toContain('Open a draft twice.');
    expect(inputOf(effects)).not.toContain('local storage');
    expect(effects.files.get(brief.designChoicesFile)).toBe(
      '- Drafts live in local storage.\n'
    );
  });

  test('a description of design choices alone is no source, so no distiller runs', async () => {
    const effects = world({
      description: '## Design choices\n\n- Drafts live in local storage.',
    });
    const {call, specs} = fakeCall([callResult({})], effects);
    const brief = await buildBrief(input(effects), call);

    expect(specs).toEqual([]);
    expect(brief.requirements).toEqual([]);
    expect(brief.sources.usedPrDescription).toBe(false);
  });

  test.each([
    ['PR description', ['Q2']],
    ['the pull request body', ['Q2']],
    ['the PR description and a message', ['Q1', 'Q2']],
    ['issue #7, PR description', ['Q1', 'Q2']],
    ['prompt (on the PR description)', ['Q1', 'Q2']],
  ])(
    'a prompt that asks for no quote is read by its labels: %s',
    async (source, kept) => {
      const brief = await distill(
        world({
          description: DESCRIPTION,
          issues: {7: {body: 'Drafts.', isWriter: true, title: 'T'}},
          prompt: UNQUOTED,
          prompts: ['Let people delete a draft.'],
        }),
        [
          {...fromDescription, source},
          {id: 'Q2', source: 'prompt', text: 'A draft can be deleted.'},
        ]
      );

      expect(idsOf(brief)).toEqual(kept);
    }
  );
});

describe('buildBrief: the description the first review reads', () => {
  test('it is written whole, without the spans GAIA adds', async () => {
    const effects = world({
      description: `${DESCRIPTION}\n<!-- gaia-build-cost:start -->\ncost\n<!-- gaia-build-cost:end -->`,
    });
    const brief = await distill(effects, []);

    expect(brief.descriptionFile).toBe(`${FOLDER}/description.md`);
    expect(effects.files.get(`${FOLDER}/description.md`)).toBe(
      `${DESCRIPTION}\n`
    );
  });

  test('an empty description gives no file', async () => {
    const effects = world({prompts: ['Let people delete a draft.']});
    const brief = await distill(effects, []);

    expect(brief.descriptionFile).toBeUndefined();
    expect(effects.files.has(`${FOLDER}/description.md`)).toBe(false);
  });
});
