import {describe, expect, test} from 'vitest';
import {TIMED_OUT_EXIT} from '../effects.js';
import {CONTEXT_ONLY_DEMAND, distill, world} from './brief-fixtures.js';
import {ok} from './fake-effects.js';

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
