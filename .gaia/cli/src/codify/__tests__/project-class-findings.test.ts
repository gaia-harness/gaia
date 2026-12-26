import {afterEach, describe, expect, test, vi} from 'vitest';
import {
  finding as fixtureFinding,
  summary,
} from '../../audit/__tests__/comment-fixtures.js';
import type * as runProcess from '../../util/run-process.js';
import {runTally, summaryBody} from './tally-fixtures.js';

type FindingFields = Parameters<typeof fixtureFinding>[0];

const bodyOf = (...findings: readonly FindingFields[]): string =>
  summaryBody(
    findings.map((fields) =>
      fixtureFinding({category: 'team/flaky-import', ...fields})
    )
  );

const commentOf = (
  createdAt: string,
  fields: FindingFields
): Record<string, string> => ({
  authorAssociation: 'MEMBER',
  body: bodyOf(fields),
  createdAt,
});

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
          body: bodyOf(...findings),
        },
      ],
      number: Number(prNumber),
    }))
  ),
});

describe('codify-tally run over findings that name a project class', () => {
  afterEach(() => {
    vi.restoreAllMocks();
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

  test('a finding a later audit run disputed is no example under its older outcome', () => {
    const disputed = bodyOf({file: 'src/rerun.ts', outcome: 'disputed'});
    const parked = bodyOf({file: 'src/rerun.ts', outcome: 'open'});
    const recorded = {file: 'src/recorded.ts', outcome: 'recorded'} as const;
    const window = windowOf({11: [recorded], 12: [recorded]});
    const edited = {
      body: '',
      comments: [
        {
          authorAssociation: 'MEMBER',
          body: disputed,
          id: 'IC_13',
          includesCreatedEdit: true,
        },
      ],
      number: 13,
    };
    const {printed} = runTally(
      {
        ...window,
        stdout: JSON.stringify([
          ...(JSON.parse(window.stdout) as unknown[]),
          edited,
        ]),
      },
      {
        ...window,
        stdout: JSON.stringify({
          data: {
            nodes: [
              {
                id: 'IC_13',
                userContentEdits: {nodes: [{diff: disputed}, {diff: parked}]},
              },
            ],
          },
        }),
      },
      ['team/flaky-import']
    );

    expect(printed.candidates).toMatchObject([
      {
        distinct_pr_count: 3,
        example: {outcome: 'recorded', pr_number: 12},
      },
    ]);
  });

  test.each(['disputed', 'refuted'] as const)(
    'a finding a newer summary comment %s is no example from an older comment',
    (outcome) => {
      const recorded = {
        file: 'src/recorded.ts',
        outcome: 'recorded',
      } as const;
      const window = windowOf({11: [recorded], 12: [recorded]});
      const twoAccounts = {
        body: '',
        comments: [
          commentOf('2026-01-01T00:00:00Z', {
            file: 'src/rerun.ts',
            outcome: 'open',
          }),
          commentOf('2026-01-02T00:00:00Z', {file: 'src/rerun.ts', outcome}),
        ],
        number: 13,
      };
      const {printed} = runTally(
        {
          ...window,
          stdout: JSON.stringify([
            ...(JSON.parse(window.stdout) as unknown[]),
            twoAccounts,
          ]),
        },
        window,
        ['team/flaky-import']
      );

      expect(printed.candidates).toMatchObject([
        {
          distinct_pr_count: 3,
          example: {outcome: 'recorded', pr_number: 12},
        },
      ]);
    }
  );

  test.each(['fixed', 'disputed'] as const)(
    'a %s finding stays the example when a newer run refutes another of its class in the file',
    (outcome) => {
      const other = {file: 'src/other.ts', outcome} as const;
      const window = windowOf({11: [other], 12: [other]});
      const twoAccounts = {
        body: '',
        comments: [
          commentOf('2026-01-01T00:00:00Z', {
            file: 'src/rerun.ts',
            line: 10,
            outcome,
          }),
          commentOf('2026-01-02T00:00:00Z', {
            file: 'src/rerun.ts',
            line: 80,
            outcome: 'refuted',
          }),
        ],
        number: 13,
      };
      const {printed} = runTally(
        {
          ...window,
          stdout: JSON.stringify([
            ...(JSON.parse(window.stdout) as unknown[]),
            twoAccounts,
          ]),
        },
        window,
        ['team/flaky-import']
      );

      expect(printed.candidates).toMatchObject([
        {example: {line: 10, outcome, path: 'src/rerun.ts', pr_number: 13}},
      ]);
    }
  );

  test('summary comments are ordered by their last edit, not their creation', () => {
    const disputed = bodyOf({file: 'src/rerun.ts', outcome: 'disputed'});
    const parked = bodyOf({file: 'src/rerun.ts', outcome: 'open'});
    const recorded = {file: 'src/recorded.ts', outcome: 'recorded'} as const;
    const window = windowOf({11: [recorded], 12: [recorded]});
    const twoAccounts = {
      body: '',
      comments: [
        {
          authorAssociation: 'MEMBER',
          body: disputed,
          createdAt: '2026-01-01T00:00:00Z',
          id: 'IC_13',
          includesCreatedEdit: true,
        },
        {
          authorAssociation: 'MEMBER',
          body: parked,
          createdAt: '2026-01-02T00:00:00Z',
        },
      ],
      number: 13,
    };
    const {gh, printed} = runTally(
      {
        ...window,
        stdout: JSON.stringify([
          ...(JSON.parse(window.stdout) as unknown[]),
          twoAccounts,
        ]),
      },
      {
        ...window,
        stdout: JSON.stringify({
          data: {
            nodes: [
              {
                id: 'IC_13',
                userContentEdits: {
                  nodes: [
                    {diff: disputed, editedAt: '2026-01-03T00:00:00Z'},
                    {diff: parked, editedAt: '2026-01-01T00:00:00Z'},
                  ],
                },
              },
            ],
          },
        }),
      },
      ['team/flaky-import']
    );

    // The mocked history answers whatever is asked, so the request is checked.
    expect(gh).toHaveBeenCalledWith(
      expect.arrayContaining([expect.stringContaining('editedAt')]),
      expect.anything()
    );
    expect(printed.candidates).toMatchObject([
      {example: {outcome: 'recorded', pr_number: 12}},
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
