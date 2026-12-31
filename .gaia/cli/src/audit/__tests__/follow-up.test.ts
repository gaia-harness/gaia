import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {rmSync} from 'node:fs';
import path from 'node:path';
import {CLI_BUNDLE_CHECK} from '../machinery.js';
import {emptyAuditState} from '../state.js';
import type {TierPlan} from '../tier.js';
import {APP, COMMENTED, PAGE, WIKI_STATE} from './exempt-world.js';
import type {FollowUpWorld, Since} from './follow-up-world.js';
import {FEATURE, followUpWorld, HOOK, writing} from './follow-up-world.js';

let world: FollowUpWorld;

beforeAll(() => {
  world = followUpWorld();
});

afterAll(() => {
  world.remove();
});

const CODE = writing(FEATURE, 'export const feature = 2;\n');
const COMMENT = writing(APP, COMMENTED);
const HOOK_CHANGE = writing(HOOK, '#!/bin/bash\nexit 0\n');
const STANDING = {file: 'x.ts', severity: 'Minor', summary: 'left'} as const;

/** The kind and own paths of the check, or why there is none. */
const outcome = (since: Since): string => {
  const planned = world.follow(since);

  return planned.ok ?
      [planned.followUp.kind, ...planned.followUp.paths].join(' ')
    : planned.why;
};

describe('a commit after a clean run that needs no review', () => {
  test.each<[string, Since, string]>([
    [
      'a catch-up that brings in code',
      {incoming: writing(APP, PAGE.replace('Hi', 'Bye'))},
      'settled',
    ],
    [
      'a catch-up that brings in a protected path',
      {incoming: HOOK_CHANGE},
      'settled',
    ],
    [
      'a catch-up whose one conflict is in the changelog',
      {
        incoming: writing('CHANGELOG.md', '# Changelog\n\nTheirs\n'),
        resolve: writing('CHANGELOG.md', '# Changelog\n\nTheirs\nOurs\n'),
        work: writing('CHANGELOG.md', '# Changelog\n\nOurs\n'),
      },
      'settled',
    ],
    ['a comment', {own: COMMENT}, `settled ${APP}`],
    [
      'a docs page',
      {own: writing('docs/guide.md', 'New\n')},
      'settled docs/guide.md',
    ],
    [
      'a bump of the wiki state',
      {
        own: writing(
          'wiki/.state.json',
          JSON.stringify({...WIKI_STATE, last_evaluated_sha: 'c'.repeat(40)})
        ),
      },
      'settled wiki/.state.json',
    ],
    ['a changelog entry', {own: writing('CHANGELOG.md', 'New\n')}, 'settled'],
    [
      'a comment, for a specialist audit after a specialist one',
      {own: COMMENT, record: {route: 'specialist'}, route: 'specialist'},
      `settled ${APP}`,
    ],
    [
      'a comment, after a settled run that parked on CI',
      {
        incoming: writing('docs/data.json', '{}\n'),
        later: ({merged}) => [
          {head: merged, tier: 'settled', verdict: 'parked'},
        ],
        own: COMMENT,
      },
      `settled ${APP}`,
    ],
    [
      'a comment, after an interrupted run that found nothing',
      {
        incoming: writing('docs/data.json', '{}\n'),
        later: ({merged}) => [{head: merged, verdict: 'interrupted'}],
        own: COMMENT,
      },
      `settled ${APP}`,
    ],
  ])('%s', (_name, since, expected) => {
    expect(outcome(since)).toBe(expected);
  });
});

describe('a commit after a clean run that takes one review', () => {
  test.each<[string, Since, string]>([
    ['code', {own: CODE}, `review ${FEATURE}`],
    [
      'a class name',
      {own: writing(APP, PAGE.replace('"a"', '"b"'))},
      `review ${APP}`,
    ],
    [
      'an executed wiki page',
      {own: writing('wiki/concepts/Named.md', 'Other steps\n')},
      'review wiki/concepts/Named.md',
    ],
  ])('%s', (_name, since, expected) => {
    expect(outcome(since)).toBe(expected);
  });
});

describe('what leaves the run to the normal rerun', () => {
  test.each<[string, Since, string]>([
    ['its own protected path', {own: HOOK_CHANGE}, `${HOOK} is`],
    [
      'a conflict resolved by hand',
      {
        incoming: writing(FEATURE, 'export const feature = 3;\n'),
        resolve: writing(FEATURE, 'export const feature = 4;\n'),
      },
      'a conflict with its base branch',
    ],
    [
      "a conflict resolved to the branch's side",
      {
        incoming: writing(FEATURE, 'export const feature = 3;\n'),
        resolve: writing(FEATURE, 'export const feature = 1;\n'),
      },
      'a conflict with its base branch',
    ],
    [
      'a deletion resolved to the side git left',
      {
        incoming: writing(APP, PAGE.replace('Hi', 'Bye')),
        resolve: writing(APP, PAGE.replace('Hi', 'Bye')),
        work: (tree) => {
          rmSync(path.join(tree.root, APP));
        },
      },
      'a conflict with its base branch',
    ],
    [
      'a protected path both sides changed',
      {
        incoming: HOOK_CHANGE,
        resolve: HOOK_CHANGE,
        work: writing(HOOK, '#!/bin/bash\nexit 1\n'),
      },
      `${HOOK} is`,
    ],
    [
      'a last run that parked',
      {own: COMMENT, record: {verdict: 'parked'}},
      'did not end clean',
    ],
    [
      'a park after the clean run',
      {
        incoming: writing('docs/data.json', '{}\n'),
        later: ({merged}) => [{head: merged, verdict: 'parked'}],
        own: COMMENT,
      },
      'did not end clean',
    ],
    [
      'an interrupted run that left a finding',
      {
        incoming: writing('docs/data.json', '{}\n'),
        later: ({merged}) => [
          {findings: [STANDING], head: merged, verdict: 'interrupted'},
        ],
        own: COMMENT,
      },
      'leaves findings standing',
    ],
    [
      'a clean run a person accepted',
      {own: COMMENT, record: {accepted: [{id: 'review#1', reason: 'fine'}]}},
      'a person accepting',
    ],
    [
      'a clean run holding a finding an earlier head accepted',
      {
        context: {
          state: {
            ...emptyAuditState(),
            everyAccept: [
              {
                finding: {
                  file: 'x.ts',
                  id: 'review#1',
                  isScopeExceeded: true,
                  isSecurity: false,
                  number: 1,
                  severity: 'Major',
                  summary: 'too wide',
                },
                reason: 'fine',
              },
            ],
          } as never,
        },
        own: COMMENT,
        record: {
          findings: [
            {
              file: 'x.ts',
              id: 'review#1',
              outcome: 'scope-exceeded',
              severity: 'Major',
              summary: 'too wide',
            },
          ],
        },
      },
      'a person accepting',
    ],
    [
      'a clean run whose record dropped an accepted finding',
      {
        context: {
          state: {
            ...emptyAuditState(),
            everyAccept: [
              {
                finding: {
                  file: 'x.ts',
                  id: 'review#1',
                  isSecurity: false,
                  number: 1,
                  severity: 'Major',
                  summary: 'by design',
                },
                reason: 'fine',
              },
            ],
          } as never,
        },
        own: COMMENT,
        record: {findings: []},
      },
      'a person accepting',
    ],
    [
      'a pull request that ever had a security finding',
      {own: COMMENT, seenSecurity: true},
      'security',
    ],
    [
      'a newer record that may hide a break',
      {
        incoming: writing('docs/data.json', '{}\n'),
        later: ({merged}) => [
          {
            head: merged,
            replaced_break_unread: true,
            tier: 'settled',
            verdict: 'parked',
          },
        ],
        own: COMMENT,
      },
      'may hide a break',
    ],
    ['the head the clean run left', {}, 'did not end clean'],
    [
      'another base branch',
      {own: COMMENT, record: {base: 'd'.repeat(40)}},
      'another base',
    ],
    [
      'new code, for a specialist audit',
      {own: CODE, record: {route: 'specialist'}, route: 'specialist'},
      'reads the new changes itself',
    ],
    [
      'a specialist audit after a default one',
      {own: COMMENT, route: 'specialist'},
      'was not a specialist audit',
    ],
    [
      'a wording check',
      {context: {isWordingAsked: true}, own: COMMENT},
      'a wording check',
    ],
    [
      'an unread story',
      {
        context: {
          state: {
            ...emptyAuditState(),
            unreadTests: [{file: 'a.stories.tsx', reason: 'x'}],
          } as never,
        },
        own: COMMENT,
      },
      'a story file cannot be read',
    ],
  ])('%s', (_name, since, expected) => {
    expect(outcome(since)).toContain(expected);
  });

  test('an unattended run with a new change on a specialist path', () => {
    const own = writing('apps/web/app/sessions.server/new.ts', 'export {};\n');

    expect(outcome({own})).toMatch(/^review /);
    expect(outcome({context: {isUnattendedAutonomy: true}, own})).toContain(
      'asks for a specialist audit'
    );
  });
});

const inOrder =
  (...edits: NonNullable<Since['own']>[]): NonNullable<Since['own']> =>
  (tree) => {
    for (const edit of edits) edit(tree);
  };

const twoValues = (first: number, last: number): string =>
  `export const first = ${first};\n// a\n// b\n// c\n// d\nexport const last = ${last};\n`;

describe('the normal rerun after a catch-up that conflicted', () => {
  // A change elsewhere, so the plan has something to narrow to.
  const own = writing('apps/web/app/other.ts', 'export const other = 1;\n');

  // The last column is what the changes since the clean head do not show.
  test.each<[string, Since, string]>([
    [
      'a file the base branch deleted and the branch keeps',
      {
        incoming: (tree) => {
          rmSync(path.join(tree.root, APP));
        },
        resolve: COMMENT,
        work: COMMENT,
      },
      APP,
    ],
    [
      "a text conflict resolved to the branch's side",
      {
        incoming: writing(FEATURE, 'export const feature = 3;\n'),
        resolve: writing(FEATURE, 'export const feature = 1;\n'),
      },
      FEATURE,
    ],
    [
      "two conflicts in a file, one resolved to the branch's side",
      {
        incoming: writing(FEATURE, twoValues(3, 3)),
        resolve: writing(FEATURE, twoValues(1, 3)),
        work: writing(FEATURE, twoValues(1, 1)),
      },
      'first = 3',
    ],
    [
      'a conflict with a commit made after the clean run',
      {
        early: COMMENT,
        incoming: writing(APP, PAGE.replace('Greets', 'Waves')),
        resolve: COMMENT,
      },
      'Waves',
    ],
  ])('%s takes the full review', (_name, since, missed) => {
    const {planned, taken} = world.rerun({...since, own});

    expect(planned.tier).toBe('delta');
    expect(
      world.world.git(
        'diff',
        (planned as {ancestor: string}).ancestor,
        'HEAD',
        '--',
        APP,
        FEATURE
      )
    ).not.toContain(missed);
    expect(taken).toEqual({
      reason: 'the branch had a conflict with its base branch',
      tier: 'full',
    });
  });

  test.each<[string, string, TierPlan['tier']]>([
    ['on a source file takes the full review', FEATURE, 'full'],
    ['only on a CLI bundle stays narrow', '.gaia/cli/gaia', 'delta'],
  ])('after a park, one in the changelog and %s', (_name, file, tier) => {
    const {planned, taken} = world.rerun({
      incoming: inOrder(
        writing('CHANGELOG.md', '# Changelog\n\nTheirs\n'),
        writing(file, 'theirs();\n')
      ),
      own,
      record: {verdict: 'parked'},
      resolve: inOrder(
        writing('CHANGELOG.md', '# Changelog\n\nTheirs\nOurs\n'),
        writing(file, 'both();\n')
      ),
      work: inOrder(
        // Stands in for the rebuild, which a changed bundle has to pass.
        writing(CLI_BUNDLE_CHECK, 'exit 0\n'),
        writing('CHANGELOG.md', '# Changelog\n\nOurs\n'),
        writing(file, 'ours();\n')
      ),
    });

    expect(planned).toMatchObject({tier: 'delta'});
    expect(taken.tier).toBe(tier);
  });

  test('leaves the wording check of a whole wiki branch as planned', () => {
    const PLAIN = 'wiki/entities/Plain.md';
    const {planned, taken} = world.rerun({
      incoming: writing(PLAIN, 'Theirs\n'),
      resolve: writing(PLAIN, 'Ours\n'),
      work: inOrder(
        (tree) => {
          rmSync(path.join(tree.root, FEATURE));
        },
        writing(PLAIN, 'Ours\n')
      ),
    });

    expect(planned).toMatchObject({isWholeBranch: true, tier: 'prose'});
    expect(taken).toBe(planned);
  });
});
