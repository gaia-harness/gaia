import {describe, expect, test} from 'vitest';
import {distill, inputOf, world} from './brief-fixtures.js';

describe('buildBrief: what a quote must be and where it may come from', () => {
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
