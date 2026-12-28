/** A finding below Minor: what may be one, what the audit does with it, and who reads it. */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fetchWindowPrs} from '../../codify/tally-window-prs.js';
import {attributeBody} from '../../residue/attribution.js';
import {liveProvider} from '../../residue/corpus.js';
import {residueText} from '../../residue/leftovers.js';
import * as runProcess from '../../util/run-process.js';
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
import {broken, byText, fixesOf, ownFixRun} from './own-fix-world.js';
import {harness as lightHarness} from './run-harness.js';

captureOutput();
afterEach(() => vi.restoreAllMocks());

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');

const NOTE = {
  file: 'src/a.ts',
  line: 4,
  rare_case: 'the heredoc is fed to bash -c',
  severity: 'Note',
  summary: 'the text is refused too',
  worst_outcome: 'the command is reworded',
};

const LINE =
  '- `src/a.ts:4`: the text is refused too. Rare case: the heredoc is fed to bash -c. Worst outcome: the command is reworded.';

const added = (entry: Record<string, unknown>) => {
  const {context} = defaultHarness({});

  return {found: addFindings(context, 'review-1', [entry]), ...context.state};
};

const kept = (overrides: {file?: string; summary?: string} = {}) => ({
  file: 'src/a.ts',
  line: 4,
  rareCase: NOTE.rare_case,
  source: 'review-1',
  summary: NOTE.summary,
  worstOutcome: NOTE.worst_outcome,
  ...overrides,
});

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
  ])('one with %s is a Minor', (_name, overrides, isSecurity) => {
    const {found, noteFindings} = added({...NOTE, ...overrides});

    expect(found).toMatchObject([{isSecurity, severity: 'Minor'}]);
    expect(noteFindings).toBeUndefined();
  });

  test('one naming a stated requirement it breaks is a Minor with that claim', () => {
    const requirement = {
      id: 'Q1',
      text: 'the command accepts a path with a trailing slash',
    };
    const {context} = defaultHarness({});

    context.state.requirements = [{...requirement, source: 'message'}];

    expect(
      addFindings(context, 'review-1', [{...NOTE, requirement}])
    ).toMatchObject([{requirement, severity: 'Minor'}]);
    expect(context.state.noteFindings).toBeUndefined();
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
    const text = renderComment(summary({noteFindings: [kept()]}));

    expect(text.split('\n')).toContain(LINE);
    expect(text).not.toContain('not listed');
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

  const withheldProblem = 'the token is printed to the log';
  const withheldKey =
    problemKey({
      file: 'src/a.ts',
      summary: withheldProblem,
      trackedFile: 'src/a.ts',
    }) ?? '';
  const elsewhere = kept({file: 'src/b.ts', summary: 'elsewhere'});

  test.each([
    ['in the file of', 1, [withheldKey], kept(), [elsewhere.summary]],
    [
      'stating the problem of',
      1,
      [withheldKey],
      kept({file: 'src/c.ts', summary: withheldProblem}),
      [elsewhere.summary],
    ],
    ['beside more than are named by', 2, [withheldKey], kept(), []],
    ['when none is named of', 1, [], kept(), []],
  ])(
    'does not list one %s a finding an accepted park withheld',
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

const readersOf = (noteFindings: ReturnType<typeof kept>[]) => {
  const recorded = finding({outcome: 'recorded', summary: 'a real leftover'});
  const body = renderComment(
    summary({
      findings: [recorded],
      leftovers: [
        {
          class: 'audit-recorded',
          line: 4,
          path: recorded.file,
          summary: recorded.summary,
        },
      ],
      noteFindings,
    })
  );

  vi.spyOn(runProcess, 'runGh').mockImplementation((args) => {
    const pullRequest: Record<string, unknown> = {
      body: '',
      comments: [
        {
          authorAssociation: 'OWNER',
          body,
          createdAt: '2026-12-20T00:00:00Z',
          id: 'IC_1',
          includesCreatedEdit: false,
        },
      ],
      createdAt: '2026-12-20T00:00:00Z',
      headRefOid: 'a'.repeat(40),
      latestReviews: [],
      mergedAt: '2026-12-21T00:00:00Z',
      number: 7,
      reviews: [],
    };
    const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');

    return {
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify([
        Object.fromEntries(fields.map((field) => [field, pullRequest[field]])),
      ]),
    };
  });

  return {
    codify: fetchWindowPrs('/repo', new Date('2026-12-27T00:00:00Z')),
    residue: liveProvider('/repo').mergedPrs(null),
  };
};

describe('who reads the summary comment', () => {
  test('codify and residue read the same with and without notes', () => {
    const without = readersOf([]);

    expect(JSON.stringify(without.residue)).toContain('a real leftover');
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
