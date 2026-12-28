/** A finding below Minor: what may be one, what the audit does with it, and who reads it. */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {attributeBody} from '../../residue/attribution.js';
import {residueText} from '../../residue/leftovers.js';
import {NO_RESIDUALS} from '../comment-opening.js';
import {renderComment} from '../comment.js';
import {runDefaultFlow} from '../default-flow.js';
import {runAudit} from '../index.js';
import {notePart, ownFixPart} from '../prompt-parts.js';
import {addFindings} from '../review.js';
import {runFlow} from '../run.js';
import {problemKey} from '../security-record.js';
import {finding, summary} from './comment-fixtures.js';
import {harness as defaultHarness} from './default-flow-harness.js';
import {fakeEffects} from './fake-effects.js';
import {
  captureOutput,
  OPTIONS,
  parkCall,
  passingEffects,
  recordOf,
} from './index-harness.js';
import {kept, NOTE, readersOf} from './note-finding-world.js';
import {broken, byText, fixesOf, ownFixRun} from './own-fix-world.js';
import {harness as lightHarness} from './run-harness.js';

captureOutput();
afterEach(() => vi.restoreAllMocks());

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');

const LINE =
  '- `src/a.ts:4`: the text is refused too. Rare case: the heredoc is fed to bash -c. Worst outcome: the command is reworded.';

const added = (entry: Record<string, unknown>) => {
  const {context} = defaultHarness({});

  return {found: addFindings(context, 'review-1', [entry]), ...context.state};
};

describe('what may be a note', () => {
  test('a rare and harmless finding is kept apart from the findings', () => {
    const {findings, found, noteFindings} = added(NOTE);

    expect([...findings, ...found]).toEqual([]);
    expect(noteFindings).toEqual([kept()]);
  });

  test.each([
    ['no rare case', {rare_case: undefined}, false],
    ['a blank rare case', {rare_case: ' '}, false],
    ['no worst outcome', {worst_outcome: undefined}, false],
    ['a security flag', {security: true}, true],
    ['a security category', {category: 'Security'}, true],
  ])('one with %s is a Minor', (_name, overrides, isSecurity) => {
    const {found, noteFindings} = added({...NOTE, ...overrides});

    expect(found).toMatchObject([{isSecurity, severity: 'Minor'}]);
    expect(noteFindings).toBeUndefined();
  });

  test('a Minor reported again as a note stays a Minor', () => {
    const {context} = defaultHarness({});
    const [minor] = addFindings(context, 'review-1', [
      {...NOTE, severity: 'Minor'},
    ]);

    addFindings(context, 'review-2', [{...NOTE, id: minor?.id}]);

    expect(context.state.findings).toMatchObject([{severity: 'Minor'}]);
    expect(context.state.noteFindings).toBeUndefined();
  });
});

// What a `route` run does when its reviews also raise `raw`.
const outcomeOf = async (
  route: 'default' | 'light' | 'specialist',
  raw: Record<string, unknown>[]
) => {
  const isDefault = route === 'default';
  const flow = isDefault ? defaultHarness({}) : lightHarness({route});
  const {context, log, steps} = flow;
  const {runReview} = steps;

  // In place, since the harness's review pair calls the steps it holds.
  steps.runReview = async (reading, reviewCall, range) => [
    ...(await runReview(reading, reviewCall, range)),
    ...addFindings(context, reviewCall.step, raw),
  ];

  await ('runReviewPair' in steps ?
    runFlow(context, steps)
  : runDefaultFlow(context, steps));

  const {findings, leftovers, noteFindings = []} = context.state;

  return {notes: noteFindings.length, rest: {findings, leftovers, log}};
};

describe('what the audit does with a note', () => {
  test.each(['default', 'light', 'specialist'] as const)(
    'a %s run that finds only one does what a run that finds nothing does',
    async (route) => {
      const withNote = await outcomeOf(route, [NOTE]);
      const without = await outcomeOf(route, []);

      expect(withNote.notes).toBeGreaterThan(0);
      expect(without.notes).toBe(0);
      expect(withNote.rest).toEqual(without.rest);
    }
  );

  test('a run that holds one publishes clean, and lists it', async () => {
    const effects = passingEffects();

    await expect(
      runAudit(effects, OPTIONS, async ({state}) => {
        state.noteFindings = [kept()];
      })
    ).resolves.toBe(0);

    expect(recordOf(effects).verdict).toBe('clean');
    expect(parkCall(effects)).toBeUndefined();
    expect(JSON.stringify([effects.runs, [...effects.files]])).toContain(
      'Rare case: the heredoc is fed to bash -c.'
    );
  });

  test('a rare and harmless break of its own fix is one, and is not repaired', async () => {
    const run = ownFixRun({
      reviews: [
        [
          broken({
            rare_and_harmless: true,
            rare_case: NOTE.rare_case,
            summary: 'a rare flicker',
            worst_outcome: NOTE.worst_outcome,
          }),
        ],
      ],
    });

    await run.run();

    expect(fixesOf(run)).toHaveLength(1);
    expect(byText(run, 'a rare flicker')).toBeUndefined();
    expect(run.context.state.noteFindings).toMatchObject([
      {summary: 'a rare flicker'},
    ]);
  });
});

describe('the summary comment', () => {
  test('shows a note as one line, with no fix', () => {
    const text = renderComment(
      summary({
        noteFindings: [
          kept({summary: 'the text is refused too. Fix: also match bash -c.'}),
        ],
      })
    );

    expect(text.split('\n')).toContain(LINE);
    expect(text).not.toContain('not listed');
  });

  test('keeps the whole summary of a note that mentions a fix mid-sentence', () => {
    const text = renderComment(
      summary({
        noteFindings: [
          kept({summary: 'a line that opens with Fix: is read twice'}),
        ],
      })
    );

    expect(text).toContain(
      ': a line that opens with Fix: is read twice. Rare case:'
    );
  });

  test('names the description, and ends each sentence once', () => {
    const text = renderComment(
      summary({
        noteFindings: [
          {
            ...kept({file: 'PR body', summary: 'it prints "try again."'}),
            rareCase: 'an odd name (rare.)',
            worstOutcome: 'it is retried…',
          },
        ],
      })
    );

    expect(text.split('\n')).toContain(
      '- `PR body:4`: it prints "try again." Rare case: an odd name (rare.) Worst outcome: it is retried.'
    );
  });

  test('does not say that nothing was left when it lists one', () => {
    const text = renderComment(summary({noteFindings: [kept()]}));

    expect(text).toContain('No residuals.');
    expect(text).not.toContain(NO_RESIDUALS);
  });

  test('lists five and counts the rest', () => {
    const text = renderComment(
      summary({
        noteFindings: Array.from({length: 7}, (_, index) =>
          kept({summary: `note ${index}`})
        ),
      })
    );

    expect(text.match(/^- .*Rare case/gm)).toHaveLength(5);
    expect(text).toContain('2 more notes not listed.');
  });

  test('only counts one in the file of a security finding', () => {
    const text = renderComment(
      summary({
        findings: [finding({isSecurity: true})],
        noteFindings: [kept(), kept({file: 'src/b.ts', summary: 'elsewhere'})],
      })
    );

    expect(text).not.toContain(NOTE.summary);
    expect(text).toContain('elsewhere');
    expect(text).toContain('1 more note not listed.');
  });

  test.each([
    ['a park withheld', 'src/a.ts'],
    ['a park withheld', 'wiki/decisions/Stories as Tests.md'],
    ['a person accepted', 'src/a.ts'],
    ['a person accepted', 'wiki/decisions/Stories as Tests.md'],
    ['a person accepted', 'wiki/decisions/Stories as Tests.md:12'],
  ])('only counts one in the file of a finding %s: %s', (how, cited) => {
    const file = cited.replace(/:\d+$/, '');
    const held = finding({file: cited, isSecurity: true, trackedFile: file});
    const note = {...kept({file}), trackedFile: file};
    const text = renderComment(
      summary({
        noteFindings: [note, kept({file: 'src/b.ts', summary: 'elsewhere'})],
        ...(how === 'a park withheld' ?
          {withheldDeferred: 1, withheldProblems: [problemKey(held) ?? '']}
        : {accepted: [{finding: {...held, number: 1}, reason: 'known'}]}),
      })
    );

    expect(text).not.toContain(NOTE.summary);
    expect(text).toContain('elsewhere');
    expect(text).toContain('1 more note not listed.');
  });

  const withheldProblem = 'the token is printed to the log';
  const withheldKey =
    problemKey({
      file: 'src/a.ts',
      summary: withheldProblem,
      trackedFile: 'src/a.ts',
    }) ?? '';
  const elsewhere = kept({file: 'src/b.ts', summary: 'elsewhere'});

  test.each([
    [
      'in the file of a finding an accepted park withheld',
      1,
      [withheldKey],
      kept(),
      [elsewhere.summary],
    ],
    [
      'stating the problem of a finding an accepted park withheld',
      1,
      [withheldKey],
      kept({file: 'src/c.ts', summary: withheldProblem}),
      [elsewhere.summary],
    ],
    [
      'when an accepted park withheld more findings than it names',
      2,
      [withheldKey],
      kept(),
      [],
    ],
    ['when an accepted park names no finding it withheld', 1, [], kept(), []],
  ])(
    'does not list one %s',
    (_name, withheldDeferred, withheldProblems, hidden, listed) => {
      const text = renderComment(
        summary({
          noteFindings: [hidden, elsewhere],
          withheldDeferred,
          withheldProblems,
        })
      );
      const noteLines = text.match(/^- .*Rare case.*$/gm) ?? [];

      expect(
        noteLines.map((line) => listed.find((each) => line.includes(each)))
      ).toEqual(listed);
      expect(text).not.toContain(hidden.summary);
      expect(text).toContain(
        listed.length > 0 ? '1 more note not listed.' : '2 notes not listed.'
      );
    }
  );
});

describe('who reads the summary comment', () => {
  test('codify and residue read the same with and without notes', () => {
    const without = readersOf([]);

    expect(JSON.stringify(without.residue)).toContain('a real leftover');
    expect(without.codify).toMatchObject({
      ghOk: true,
      prs: [
        {
          findings: [{location: {path: 'src/a.ts'}}],
          pr_number: 7,
        },
      ],
    });
    expect(readersOf([kept(), kept({summary: '### Residuals'})])).toEqual(
      without
    );
  });

  test('residue still reads a comment posted before notes existed', () => {
    const body = [
      '<!-- gaia-audit-summary -->',
      '## Audit summary',
      '',
      '<!-- gaia-audit-leftovers:start -->',
      '- 🟡 Minor · an older leftover. <!-- gaia-debt-key: v1 class=audit-recorded path=src/a.ts line=4 -->',
      '<!-- gaia-audit-leftovers:end -->',
    ].join('\n');
    const {entries, malformed} = attributeBody(
      residueText('', [{authorAssociation: 'OWNER', body}])
    );

    expect(entries).toMatchObject([
      {raw_key: expect.stringContaining('path=src/a.ts line=4')},
    ]);
    expect(malformed).toEqual([]);
  });
});

const machinery = (names: readonly string[]) => {
  const effects = fakeEffects({});

  for (const name of names) {
    const file = `.gaia/audit/prompts/${name}.md`;

    effects.files.set(
      `/machinery/${file}`,
      readFileSync(path.join(REPOSITORY_ROOT, file), 'utf8')
    );
  }

  return {effects, machineryRoot: '/machinery'};
};

describe('the prompt that offers a note', () => {
  test('takes its meaning of rare and harmless from the own-fix prompt', () => {
    const context = machinery(['note', 'review-own-fix']);
    const meaning = /only when it is rare and harmless: (.+?)\. Rewording/.exec(
      notePart(context)[0] ?? ''
    )?.[1];

    expect(meaning).toContain('nothing is lost');
    expect(ownFixPart(context)[0]).toContain(meaning);
  });

  test.each([[['review-own-fix']], [['note']]])(
    'is left out when the merge base has only %s',
    (names) => {
      expect(notePart(machinery(names))).toEqual([]);
    }
  );
});
