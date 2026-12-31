// gaia-line-limit: exempt until this file is split
import {afterAll, beforeAll, describe, expect, test} from 'vitest';
import {chmodSync, readFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {isBundleRebuilt} from '../bundle-check.js';
import {CLI_BUNDLE_CHECK} from '../machinery.js';
import {emptyAuditState} from '../state.js';
import type {FlowContext} from '../state.js';
import type {TierPlan} from '../tier.js';
import {APP, effects, exemptWorld, PAGE, WIKI_STATE} from './exempt-world.js';
import {
  CODE,
  COMMENT,
  HOOK_CHANGE,
  normalRerunCases,
} from './follow-up-cases.js';
import type {FollowUpWorld, Since} from './follow-up-world.js';
import {FEATURE, followUpWorld, HOOK, writing} from './follow-up-world.js';

let world: FollowUpWorld;

beforeAll(() => {
  world = followUpWorld();
});

afterAll(() => {
  world.remove();
});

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
  test.each(normalRerunCases)('%s', (_name, since, expected) => {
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

const remove =
  (file: string): NonNullable<Since['own']> =>
  (tree) => {
    rmSync(path.join(tree.root, file));
  };

describe("a commit that puts back the base branch's change", () => {
  const incoming = writing(APP, PAGE.replace('Hi', 'Bye'));

  test('is in what the follow-up review reads', () => {
    const since: Since = {incoming, own: writing(APP, PAGE)};

    expect(outcome(since)).toBe(`review ${APP}`);
    expect(world.shown(since, 'follow-up')).toMatch(/^-.*Bye/m);
  });

  test('is in what the narrow rerun reads', () => {
    const since: Since = {
      incoming,
      own: inOrder(writing(APP, PAGE), CODE),
      record: {verdict: 'parked'},
    };

    expect(world.rerun(since).taken.tier).toBe('delta');
    expect(world.shown(since, 'rerun')).toMatch(/^-.*Bye/m);
  });
});

describe('a catch-up after which both sides changed the CLI and its bundle', () => {
  const BUNDLE = '.gaia/cli/gaia';
  const ours = writing('.gaia/cli/src/ours.ts', 'ours();\n');
  const theirs = writing('.gaia/cli/src/theirs.ts', 'theirs();\n');
  const since: Since = {
    incoming: inOrder(theirs, writing(BUNDLE, 'theirs();\n')),
    own: writing('docs/data.json', '{}\n'),
    resolve: writing(BUNDLE, 'ours();\ntheirs();\n'),
    work: inOrder(
      // Stands in for the rebuild: a bundle is its source files joined.
      writing(
        CLI_BUNDLE_CHECK,
        'cat .gaia/cli/src/ours.ts .gaia/cli/src/theirs.ts | cmp -s - .gaia/cli/gaia\n'
      ),
      ours,
      writing(BUNDLE, 'ours();\n')
    ),
  };

  test('takes the check when the bundle is a rebuild of its source', () => {
    expect(outcome(since)).toBe(`review ${BUNDLE} docs/data.json`);
  });

  test.each<[string, Since, string]>([
    ['is the only new change', {own: undefined}, `settled ${BUNDLE}`],
    [
      'comes with a comment and a changelog entry',
      {own: inOrder(COMMENT, writing('CHANGELOG.md', 'New\n'))},
      `settled ${BUNDLE} ${APP}`,
    ],
    [
      'comes with a changed source file',
      {
        own: inOrder(
          writing('.gaia/cli/src/ours.ts', 'more();\n'),
          writing(BUNDLE, 'more();\ntheirs();\n')
        ),
      },
      `review ${BUNDLE} .gaia/cli/src/ours.ts`,
    ],
  ])('takes the check when a proven bundle %s', (_name, change, expected) => {
    expect(outcome({...since, ...change})).toBe(expected);
  });

  test.each<[string, Since, string]>([
    [
      'the bundle is no rebuild of its source',
      {resolve: writing(BUNDLE, 'ours();\n')},
      'its rebuild check did not pass',
    ],
    [
      'an unproven bundle is the only new change',
      {own: undefined, resolve: writing(BUNDLE, 'ours();\n')},
      'its rebuild check did not pass',
    ],
    ['the bundle is gone', {own: remove(BUNDLE)}, 'its rebuild check did not'],
    [
      'the bundle changes its file mode',
      {
        own: ({root}) => {
          chmodSync(path.join(root, BUNDLE), 0o755);
        },
      },
      'changes its file mode',
    ],
    [
      'another protected path changed too',
      {own: HOOK_CHANGE, resolve: writing(BUNDLE, 'ours();\n')},
      `${HOOK} is`,
    ],
    [
      'a specialist audit reads the changes, with no rebuild first',
      {
        record: {route: 'specialist'},
        resolve: writing(BUNDLE, 'ours();\n'),
        route: 'specialist',
      },
      'reads the new changes itself',
    ],
  ])('refuses when %s', (_name, change, expected) => {
    expect(outcome({...since, ...change})).toContain(expected);
  });
});

test('the rebuild check runs once for two questions about one commit', () => {
  const tree = exemptWorld();

  try {
    const runs = path.join(tree.root, '..', 'runs');

    tree.put(CLI_BUNDLE_CHECK, `echo run >> '${runs}'\n`);
    tree.commit();

    const context = {
      effects,
      machineryRoot: tree.root,
      root: tree.root,
      state: emptyAuditState(),
    } as unknown as FlowContext;

    expect(isBundleRebuilt(context)).toBe(true);
    expect(isBundleRebuilt(context)).toBe(true);
    expect(readFileSync(runs, 'utf8')).toBe('run\n');
  } finally {
    tree.remove();
  }
});

const twoValues = (first: number, last: number): string =>
  `export const first = ${first};\n// a\n// b\n// c\n// d\nexport const last = ${last};\n`;

test('the narrow rerun reads what the base branch changed in a file of the branch', () => {
  const file = 'apps/web/app/values.ts';
  const since: Since = {
    incoming: writing(file, twoValues(0, 3)),
    record: {verdict: 'parked'},
    shared: writing(file, twoValues(0, 0)),
    work: writing(file, twoValues(1, 0)),
  };

  expect(world.rerun(since).taken.tier).toBe('delta');
  expect(world.shown(since, 'rerun')).toMatch(/^\+export const last = 3;/m);
});

test('the narrow rerun reads a new change to a file the base branch left alone once', () => {
  const since: Since = {
    incoming: writing(APP, PAGE.replace('Hi', 'Bye')),
    own: CODE,
    record: {verdict: 'parked'},
  };

  expect(world.rerun(since).taken.tier).toBe('delta');
  expect(
    world.shown(since, 'rerun').match(/^\+export const feature = 2;/gm)
  ).toHaveLength(1);
});

const SPLIT = 'apps/web/app/split';
const ROWS = 'export const rows = [1, 2, 3, 4, 5, 6, 7, 8];\n';
const COLUMNS = "export const columns = ['a', 'b', 'c', 'd', 'e'];\n";

/** The branch moves one folder's files to two, while the base branch adds one to it. */
const renameSplit = {
  incoming: writing(`${SPLIT}/added.ts`, 'export const added = 1;\n'),
  resolve: remove(`${SPLIT}/added.ts`),
  shared: inOrder(
    writing(`${SPLIT}/rows.ts`, ROWS),
    writing(`${SPLIT}/columns.ts`, COLUMNS)
  ),
  work: inOrder(
    remove(`${SPLIT}/rows.ts`),
    remove(`${SPLIT}/columns.ts`),
    writing('apps/web/app/rows/rows.ts', ROWS),
    writing('apps/web/app/columns/columns.ts', COLUMNS)
  ),
};

describe('the normal rerun after a catch-up that conflicted', () => {
  // A change elsewhere, so the plan has something to narrow to.
  const own = writing('apps/web/app/other.ts', 'export const other = 1;\n');

  // The last column is what the changes since the clean head do not show.
  test.each<[string, Since, string]>([
    [
      'a file the base branch deleted and the branch keeps',
      {incoming: remove(APP), resolve: COMMENT, work: COMMENT},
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
    ['a directory rename split, which lists no path', renameSplit, 'added'],
    [
      'a directory rename split beside a changelog conflict',
      {
        ...renameSplit,
        incoming: inOrder(
          renameSplit.incoming,
          writing('CHANGELOG.md', '# Changelog\n\nTheirs\n')
        ),
        resolve: inOrder(
          renameSplit.resolve,
          writing('CHANGELOG.md', '# Changelog\n\nTheirs\nOurs\n')
        ),
        work: inOrder(
          renameSplit.work,
          writing('CHANGELOG.md', '# Changelog\n\nOurs\n')
        ),
      },
      'added',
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
        FEATURE,
        SPLIT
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

  test("after a park, a bundle conflict resolved to the branch's side stays narrow", () => {
    const bundle = '.gaia/cli/gaia';
    const {planned, taken} = world.rerun({
      incoming: writing(bundle, 'theirs();\n'),
      own,
      record: {verdict: 'parked'},
      resolve: writing(bundle, 'ours();\n'),
      work: inOrder(
        writing(CLI_BUNDLE_CHECK, 'exit 0\n'),
        writing(bundle, 'ours();\n')
      ),
    });

    expect(planned).toMatchObject({tier: 'delta'});
    expect(taken.tier).toBe('delta');
  });

  test('leaves the wording check of a whole wiki branch as planned', () => {
    const PLAIN = 'wiki/entities/Plain.md';
    const {planned, taken} = world.rerun({
      incoming: writing(PLAIN, 'Theirs\n'),
      resolve: writing(PLAIN, 'Ours\n'),
      work: inOrder(remove(FEATURE), writing(PLAIN, 'Ours\n')),
    });

    expect(planned).toMatchObject({isWholeBranch: true, tier: 'prose'});
    expect(taken).toBe(planned);
  });
});
