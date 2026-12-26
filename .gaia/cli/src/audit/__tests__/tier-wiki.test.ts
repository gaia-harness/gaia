import {describe, expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {proseSummary} from '../prose-summary.js';
import type {AuditRecord} from '../record.js';
import type {TierPlan} from '../tier.js';
import {
  BASE,
  EARLIER,
  EXECUTED,
  PAGE,
  page,
  plan,
  REPORT,
  REPOSITORY_ROOT,
  repositoryClasses,
  STATE,
  STATE_BEFORE,
  stateFile,
  WORDING,
} from './tier-wiki-world.js';
import type {Sides, World} from './tier-wiki-world.js';

// The rule: a default run takes the wording check over the whole branch when
// every changed path is one of the allowed kinds, each proven, and nothing an
// earlier run on the pull request left standing needs a code review. Any one
// refused path takes the whole run to the full audit.
const allowed: Record<string, [string, Sides]> = {
  'a changed updated date': [
    'wiki/modules/State.md',
    [page('Same.'), page('Same.', '2026-12-25')],
  ],
  'a generated report, its tables and code included': [
    REPORT,
    ['# Report 1\n\n| a |\n| - |\n', '# Report 2\n\n`x`\n'],
  ],
  'a new state value': [
    STATE,
    [stateFile(), stateFile({...STATE_BEFORE, last_evaluated_sha: 'b2'})],
  ],
  'page wording': [PAGE, WORDING],
  'the index': ['wiki/index.md', WORDING],
};

const refused: Record<string, [string, Sides]> = {
  'a changed code block': [
    PAGE,
    [page('Run:\n\n```bash\nls\n```'), page('Run:\n\n```bash\nrm\n```')],
  ],
  'a changed frontmatter key beside the date': [
    PAGE,
    [
      page('Same.'),
      page('Same.', '2026-12-25').replace('type: module', 'type: flow'),
    ],
  ],
  'a changed inline code span': [
    PAGE,
    [page('Run `ls` first.'), page('Run `rm` first.')],
  ],
  'a code file': ['apps/web/app/root.tsx', ['a', 'b']],
  'a deleted page with no frontmatter': [
    'wiki/concepts/Old.md',
    ['Do this.\n', undefined],
  ],
  'a dropped state key': [STATE, [stateFile(), stateFile({version: 1})]],
  'an added instruction file among the reports': [
    'wiki/meta/CLAUDE.md',
    [undefined, 'Always do this.\n'],
  ],
  'an added state file': [STATE, [undefined, stateFile()]],
  'a new page with no frontmatter': [
    'wiki/concepts/New.md',
    [undefined, 'Do this.\n'],
  ],
  'a new state key': [
    STATE,
    [stateFile(), stateFile({...STATE_BEFORE, other: 'x'})],
  ],
  'an instruction file in the wiki': [
    'wiki/CLAUDE.md',
    ['Never do this.\n', 'Always do this.\n'],
  ],
  'another file in the wiki folder': ['wiki/tool.sh', ['a', 'b']],
  'an updated value that is not a date': [
    PAGE,
    [page('Same.'), page('Same.', 'soon')],
  ],
  'a page whose steps Claude executes': [EXECUTED, WORDING],
  'a rule': ['.claude/rules/x.md', WORDING],
  'a skill': ['.claude/skills/x/SKILL.md', WORDING],
  'a state file that does not parse': [STATE, [stateFile(), '{"version": 1']],
  'a state value of another type': [
    STATE,
    [stateFile(), stateFile({...STATE_BEFORE, version: '1'})],
  ],
  'Markdown outside the wiki': ['docs/guide.md', WORDING],
};

type Case = [string, [string, Sides][], TierPlan['tier']];

describe('the first run of a wiki wording change', () => {
  const everyAllowed = Object.values(allowed);

  test.each<Case>([
    ...Object.entries(allowed).map(([name, file]): Case => [
      `${name}: the wording check`,
      [file],
      'prose',
    ]),
    ['every allowed kind together: the wording check', everyAllowed, 'prose'],
    ...Object.entries(refused).flatMap(([name, file]): Case[] => [
      [`${name}: the full audit`, [file], 'full'],
      [
        `every allowed kind and ${name}: the full audit`,
        [...everyAllowed.filter(([other]) => other !== file[0]), file],
        'full',
      ],
    ]),
  ])('%s', (_name, files, tier) => {
    expect(plan({files: Object.fromEntries(files)}).tier).toBe(tier);
  });

  test('reads the whole branch from its merge base', () => {
    expect(plan({files: {[PAGE]: WORDING}})).toMatchObject({
      ancestor: BASE,
      isWholeBranch: true,
      paths: [PAGE],
      priorFindings: [],
    });
  });

  test('reads a class set to null as empty', () => {
    const classes = JSON.stringify({
      ...(JSON.parse(repositoryClasses()) as object),
      maintainerExecutedWiki: null,
      maintainerSpecialist: null,
      specialist: null,
    });

    expect(plan({classes, files: {[PAGE]: WORDING}}).tier).toBe('prose');
  });

  test.each<[string, Omit<World, 'files'>]>([
    ['under --specialist', {route: 'specialist'}],
    ['under --loop', {route: 'loop'}],
    ['on a changed file mode', {modeChanged: [PAGE]}],
    ['on a protected page', {protectedPath: PAGE}],
    ['on an enforcement path', {enforcement: PAGE}],
    ['once a run raised a security finding', {securitySeen: true}],
    [
      'when the merge base has no list of executed pages',
      {
        classes: JSON.stringify({
          ...(JSON.parse(repositoryClasses()) as object),
          executedWiki: undefined,
        }),
      },
    ],
  ])('is audited in full %s', (_name, world) => {
    expect(plan({files: {[PAGE]: WORDING}, ...world}).tier).toBe('full');
  });
});

describe('a later run of a wiki wording change', () => {
  const files = {[PAGE]: WORDING};
  const wording = {
    file: PAGE,
    id: 'prose-check#1',
    line: 6,
    outcome: 'recorded',
    severity: 'Minor',
    summary: proseSummary({criterion: 'truthful', fix: 'y', text: 'x'}),
  } as const;
  const defect = {...wording, id: 'review#1', summary: 'it breaks'};

  test('reads the whole branch again when only wording findings stand', () => {
    expect(plan({files, record: {findings: [wording]}})).toMatchObject({
      isWholeBranch: true,
      tier: 'prose',
    });
  });

  test('reads the whole branch again when another finding was fixed', () => {
    expect(
      plan({files, record: {findings: [{...defect, outcome: 'fixed'}]}})
    ).toMatchObject({isWholeBranch: true, tier: 'prose'});
  });

  test('reads the whole branch again after a clean run', () => {
    expect(
      plan({
        files,
        record: {
          reason: 'clean',
          reviewed: true,
          reviewed_head: EARLIER,
          verdict: 'clean',
        },
      })
    ).toMatchObject({ancestor: BASE, isWholeBranch: true, tier: 'prose'});
  });

  test('keeps the leftovers of the newest record', () => {
    const leftovers = [
      {
        class: 'audit-approved-wording-unchecked',
        line: 4,
        path: PAGE,
        summary: 'the approved wording was not checked',
      },
    ];

    // Rows of the prose check itself, which this run repeats in full.
    const repeated = [
      'audit-prose-unchecked',
      'audit-prose-neighbours-truncated',
    ].map((name) => ({class: name, line: 0, path: '-', summary: name}));
    const recorded = [...leftovers, ...repeated];

    expect(plan({files, record: {leftovers: recorded}})).toMatchObject({
      isWholeBranch: true,
      leftovers,
    });
    // An interrupted run keeps the rows of the park it replaced.
    expect(
      plan({
        files,
        record: {
          park: {findings: [], leftovers: recorded, route: 'default'},
          verdict: 'interrupted',
        },
      })
    ).toMatchObject({isWholeBranch: true, leftovers});
  });

  test.each<[string, Partial<AuditRecord>]>([
    ['another finding stands', {findings: [wording, defect]}],
    [
      'the park an interrupted run replaced left another finding',
      {
        park: {findings: [defect], route: 'default'},
        verdict: 'interrupted',
      },
    ],
    ['the record does not say what stands', {findings: undefined}],
  ])('is audited in full when %s', (_name, record) => {
    expect(plan({files, record}).tier).toBe('full');
  });
});

describe('a later run after an earlier reviewed record', () => {
  const reviewed: Partial<AuditRecord> = {
    reason: 'clean',
    reviewed: true,
    reviewed_head: EARLIER,
    verdict: 'clean',
  };
  const codeReviewed: Partial<AuditRecord> = {...reviewed, tier: 'full'};
  // The wording check's own record, planned from the merge base.
  const wordingChecked: Partial<AuditRecord> = {...reviewed, ancestor: BASE};
  const defect = {
    file: PAGE,
    id: 'review#1',
    line: 6,
    outcome: 'recorded',
    severity: 'Minor',
    summary: 'it breaks',
  } as const;

  const codeSpan: Sides = [page('Run `ls` first.'), page('Run `rm` first.')];
  const code: Sides = ['a', 'b'];

  // The rule: once a code review has read the branch, a later run reads only
  // what changed since, and a page Claude executes is reviewed even then. A
  // wording check is no code review, so after one alone the branch is audited
  // in full.
  test.each<[string, Pick<World, 'files' | 'since'>, TierPlan['tier']]>([
    ['an executed page', {files: {[EXECUTED]: WORDING}}, 'delta'],
    [
      'an executed page, on a branch that changed code before',
      {files: {[EXECUTED]: WORDING, 'src/a.ts': code}, since: [EXECUTED]},
      'delta',
    ],
    [
      'a page, on a branch that changed an executed page before',
      {files: {[EXECUTED]: WORDING, [PAGE]: WORDING}, since: [PAGE]},
      'prose',
    ],
    ['an inline code span', {files: {[PAGE]: codeSpan}}, 'delta'],
    [
      'a page, on a branch that changed code before',
      {files: {[PAGE]: WORDING, 'src/a.ts': code}, since: [PAGE]},
      'prose',
    ],
    ['code', {files: {[PAGE]: WORDING, 'src/a.ts': code}}, 'delta'],
  ])('narrows to a change of %s', (_name, world, tier) => {
    const narrowed = plan({...world, record: codeReviewed});

    expect(narrowed).toMatchObject({ancestor: EARLIER, tier});
    expect(narrowed).not.toHaveProperty('isWholeBranch');
    expect(plan({...world, record: wordingChecked}).tier).toBe('full');
  });

  test('narrows and carries a finding that is not about wording', () => {
    expect(
      plan({
        files: {[PAGE]: WORDING},
        record: {...codeReviewed, findings: [defect]},
      })
    ).toMatchObject({ancestor: EARLIER, priorFindings: [defect]});
  });

  test('narrows a wiki-only branch when the merge base has the route off', () => {
    const classes = JSON.stringify({
      ...(JSON.parse(repositoryClasses()) as object),
      executedWiki: undefined,
    });

    expect(
      plan({classes, files: {[PAGE]: WORDING}, record: codeReviewed}).tier
    ).not.toBe('full');
  });
});

describe('the executed pages this repository lists', () => {
  const {executedWiki = [], maintainerExecutedWiki = []} = JSON.parse(
    repositoryClasses()
  ) as {executedWiki?: string[]; maintainerExecutedWiki?: string[]};

  test('both lists hold pages', () => {
    expect(executedWiki.length).toBeGreaterThan(0);
    expect(maintainerExecutedWiki.length).toBeGreaterThan(0);
  });

  // An empty list would run no case, which the test above refuses.
  test.each([...executedWiki, ...maintainerExecutedWiki])(
    '%s exists and takes the full audit',
    (file) => {
      expect(readFileSync(path.join(REPOSITORY_ROOT, file), 'utf8')).not.toBe(
        ''
      );
      expect(plan({files: {[file]: WORDING}}).tier).toBe('full');
    }
  );
});
