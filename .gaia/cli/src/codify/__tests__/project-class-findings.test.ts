import {afterEach, describe, expect, test, vi} from 'vitest';
import {
  finding as fixtureFinding,
  summary,
} from '../../audit/__tests__/comment-fixtures.js';
import type * as runProcess from '../../util/run-process.js';
import {runTally, summaryBody} from './tally-fixtures.js';

describe('codify-tally run over findings that name a project class', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  type FindingFields = Parameters<typeof fixtureFinding>[0];

  const windowOf = (
    findingsByPr: Readonly<Record<number, readonly FindingFields[]>>
  ): runProcess.ProcessResult => ({
    exitCode: 0,
    stderr: '',
    stdout: JSON.stringify(
      Object.entries(findingsByPr).map(([prNumber, findings]) => ({
        body: '',
        comments: [
          {
            authorAssociation: 'MEMBER',
            body: summaryBody(
              findings.map((fields) =>
                fixtureFinding({category: 'team/flaky-import', ...fields})
              )
            ),
          },
        ],
        number: Number(prNumber),
      }))
    ),
  });

  test('the class is one candidate, its example the newest fixed finding that names a file', () => {
    const window = windowOf({
      11: [{file: 'src/older.ts', line: 3, outcome: 'fixed'}],
      12: [
        {file: 'src/open.ts', line: 5, outcome: 'open'},
        {file: 'src/fixed.ts', line: 7, outcome: 'fixed'},
      ],
      13: [
        {file: 'src/newest.ts', line: 9, outcome: 'recorded'},
        {file: 'PR body', outcome: 'fixed'},
      ],
    });
    const {printed} = runTally(window, window, ['team/flaky-import']);

    expect(printed.candidates).toMatchObject([
      {
        example: {
          head: summary().head,
          line: 7,
          outcome: 'fixed',
          path: 'src/fixed.ts',
          pr_number: 12,
        },
        finding_class: 'team/flaky-import',
      },
    ]);
  });

  test('a disputed finding is the example only when no other names a file', () => {
    const recorded = {file: 'src/recorded.ts', outcome: 'recorded'} as const;
    const disputed = {file: 'src/disputed.ts', outcome: 'disputed'} as const;

    const exampleOf = (oldest: FindingFields): unknown => {
      const window = windowOf({11: [oldest], 12: [disputed], 13: [disputed]});

      return runTally(window, window, ['team/flaky-import']).printed.candidates;
    };

    expect(exampleOf(recorded)).toMatchObject([
      {example: {outcome: 'recorded', path: 'src/recorded.ts', pr_number: 11}},
    ]);
    expect(exampleOf(disputed)).toMatchObject([
      {example: {outcome: 'disputed', pr_number: 13}},
    ]);
  });

  test('an example names no commit when the run line holds no commit id', () => {
    const window = windowOf({11: [{}], 12: [{}], 13: [{}]});
    const {printed} = runTally(
      {
        ...window,
        stdout: window.stdout.replaceAll(summary().head, 'main;id'),
      },
      window,
      ['team/flaky-import']
    );

    expect(printed.candidates).toMatchObject([{example: {head: null}}]);
  });

  test('an example of a finding with no single line has a null line', () => {
    const wholeFile = [{file: 'src/whole.ts', line: 0}];
    const window = windowOf({11: wholeFile, 12: wholeFile, 13: wholeFile});
    const {printed} = runTally(window, window, ['team/flaky-import']);

    expect(printed.candidates).toMatchObject([
      {example: {line: null, path: 'src/whole.ts'}},
    ]);
  });

  test('a class whose findings name no file has no example', () => {
    const fileless = [{file: 'PR body'}];
    const window = windowOf({11: fileless, 12: fileless, 13: [{file: ''}]});
    const {printed} = runTally(window, window, ['team/flaky-import']);

    expect(printed.candidates).toMatchObject([{example: null}]);
  });

  test('a class the project does not list is only counted', () => {
    const window = windowOf({11: [{}], 12: [{}], 13: [{}]});
    const {printed} = runTally(window);

    expect(printed.candidates).toEqual([]);
    expect(printed.category_counts).toEqual([
      {category: 'team/flaky-import', distinct_pr_count: 3},
    ]);
  });
});
