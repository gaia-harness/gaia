import {describe, expect, test} from 'vitest';
import type {ProcessResult} from '../../util/run-process.js';
import {renderComment} from '../comment.js';
import {tierFields} from '../record-tier-fields.js';
import {firstReviewRange, fixReviewRange} from '../scoped-review.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState, findingOutcomes, PR_BODY_FILE} from '../state.js';
import type {NarrowPlan} from '../tier.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {summary} from './publish-world.js';

const BASE = 'b'.repeat(40);
const READ = 'c'.repeat(40);
const FOLDER = '/f';

type World = {
  diffFails?: boolean;
  fixPaths?: string[];
  isDiffOptionUnknown?: boolean;
  isGitTooOld?: boolean;
  namesFail?: boolean;
  protectedPaths?: string[];
};

const hunkDiff = (world: World): ProcessResult => {
  if (world.isDiffOptionUnknown === true) return fail('unknown option', 129);

  return world.diffFails === true ? fail() : ok('@@ hunk @@\n');
};

const answer =
  (world: World) =>
  (call: RunCall): ProcessResult | undefined => {
    const {args, command} = call;

    if (command === 'bash') {
      if (args.includes('enforcement-paths')) return ok('');

      return (world.protectedPaths ?? []).includes(args.at(-1) ?? '') ?
          ok()
        : fail('', 1);
    }

    if (args.includes('check-attr')) {
      return world.isGitTooOld === true ? fail('unknown option', 129) : ok('');
    }

    // HEAD's enforcement list.
    if (args.includes('show')) return ok('ENFORCEMENT_PATHS=(\n)\n');

    if (args.includes('-W')) return hunkDiff(world);

    if (args.includes('--name-only')) {
      if (world.namesFail === true) return fail();

      return ok((world.fixPaths ?? ['src/a.ts']).join('\0'));
    }

    return undefined;
  };

const contextFor = (
  world: World = {},
  {hasDeltaPrompt = true}: {hasDeltaPrompt?: boolean} = {}
): FlowContext & {effects: FakeEffects} => {
  const effects = fakeEffects({onRun: answer(world)});

  if (hasDeltaPrompt) {
    effects.files.set('/machinery/.gaia/audit/prompts/review-delta.md', 'x');
  }

  return {
    auditFolder: FOLDER,
    base: BASE,
    branch: 'feat/x',
    briefFile: `${FOLDER}/brief.md`,
    call: async () => {
      throw new Error('no model call');
    },
    effects,
    hasRequirements: false,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: '/machinery',
    mainRoot: '/main',
    pr: 12,
    preAuditHead: 'e'.repeat(40),
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
    temporaryRoot: '/tmp-root',
  };
};

const delta = (overrides: Partial<NarrowPlan> = {}): NarrowPlan => ({
  ancestor: READ,
  isSpecialistSeed: false,
  paths: ['src/a.ts'],
  priorFindings: [{file: 'src/x.ts', severity: 'Minor', summary: 'standing'}],
  reason: `changes since ${READ.slice(0, 9)}`,
  tier: 'delta',
  ...overrides,
});

const finding = (overrides: Partial<Finding>): Finding => ({
  category: 'defect',
  failureScenario: 'f',
  file: 'src/a.ts',
  id: 'review#1',
  isSecurity: false,
  notes: [],
  outcome: 'open',
  severity: 'Minor',
  source: 'review',
  summary: 'a plain finding',
  ...overrides,
});

describe('the first review', () => {
  test('a full or unplanned run reviews the whole branch', () => {
    expect(firstReviewRange(contextFor(), {isSpecialist: false})).toEqual({
      range: `${BASE}...HEAD`,
    });
  });

  test('a delta reviews the hunks since the ancestor with the earlier findings', () => {
    const context = contextFor();

    context.state.tier = delta();

    const scoped = firstReviewRange(context, {isSpecialist: false});

    expect(scoped.range).toBe(`${READ}..HEAD`);
    expect(context.effects.files.get(scoped.scope?.contextFile ?? '')).toBe(
      '@@ hunk @@\n'
    );
    expect(
      context.effects.files.get(scoped.scope?.priorFindingsFile ?? '')
    ).toContain('standing');
  });

  test('a delta keeps PR-body findings from the code reviewer', () => {
    const context = contextFor();

    context.state.tier = delta({
      priorFindings: [
        {file: 'PR body', severity: 'Minor', summary: 'the body overclaims'},
        {file: 'src/x.ts', severity: 'Minor', summary: 'standing'},
      ],
    });

    const scoped = firstReviewRange(context, {isSpecialist: false});
    const prior = context.effects.files.get(
      scoped.scope?.priorFindingsFile ?? ''
    );

    expect(prior).toContain('standing');
    expect(prior).not.toContain('the body overclaims');
  });

  test('a delta keeps what an earlier run left unsettled from the code reviewer', () => {
    const context = contextFor();

    context.state.tier = delta({
      priorFindings: [
        {
          file: 'src/x.ts',
          question: 'may it be slow?',
          severity: 'Minor',
          summary: 'standing',
          unsettled: 'the fixer disputed it',
        },
      ],
    });

    const scoped = firstReviewRange(context, {isSpecialist: false});

    expect(
      JSON.parse(
        context.effects.files.get(scoped.scope?.priorFindingsFile ?? '') ?? ''
      )
    ).toEqual([{file: 'src/x.ts', severity: 'Minor', summary: 'standing'}]);
  });

  test('a git too old for the narrowed scope widens to full and logs why', () => {
    const context = contextFor({isGitTooOld: true});

    context.state.tier = delta();
    firstReviewRange(context, {isSpecialist: false});

    expect(context.state.tier).toMatchObject({tier: 'full'});
    expect(
      [...context.effects.files.values()].some((text) =>
        text.includes('scope-git-too-old')
      )
    ).toBe(true);
  });

  test('a git that rejects only the diff attribute source logs why', () => {
    const context = contextFor({isDiffOptionUnknown: true});

    context.state.tier = delta();
    firstReviewRange(context, {isSpecialist: false});

    expect(context.state.tier).toMatchObject({tier: 'full'});
    expect(
      [...context.effects.files.values()].some((text) =>
        text.includes('scope-git-too-old')
      )
    ).toBe(true);
  });

  test.each<[string, World, boolean, string]>([
    [
      'an unreadable delta',
      {diffFails: true},
      false,
      'the delta scope could not be read',
    ],
    [
      'a specialist over a default seed',
      {},
      true,
      'the earlier record was not a specialist audit',
    ],
  ])('%s widens the run to full', (_kind, world, isSpecialist, reason) => {
    const context = contextFor(world);

    context.state.tier = delta();

    expect(firstReviewRange(context, {isSpecialist}).range).toBe(
      `${BASE}...HEAD`
    );
    expect(context.state.tier).toEqual({reason, tier: 'full'});
  });
});

describe('a fix review', () => {
  const fix = {after: 'a'.repeat(40), before: 'd'.repeat(40)};

  test('reviews the fix commits with the earlier non-security findings', () => {
    const context = contextFor();

    context.state.findings.push(
      finding({id: 'review#1'}),
      finding({id: 'review#2', outcome: 'refuted', summary: 'refuted one'})
    );

    const scoped = fixReviewRange(context, 'fix-review-1', fix);

    expect(scoped.range).toBe(`${fix.before}...${fix.after}`);

    const prior = context.effects.files.get(
      scoped.scope?.priorFindingsFile ?? ''
    );

    expect(prior).toContain('a plain finding');
    expect(prior).not.toContain('refuted one');
  });

  test('hands on only open and fixed findings, each with its id', () => {
    const context = contextFor();
    // subset of .gaia/cli/src/audit/state.ts#findingOutcomes
    const settled = ['recorded', 'disputed', 'polish', 'protected'] as const;

    context.state.findings.push(
      finding({id: 'review#1', summary: 'still open'}),
      finding({id: 'review#2', outcome: 'fixed', summary: 'claimed fixed'}),
      ...settled.map((outcome, index) =>
        finding({id: `review#${index + 3}`, outcome, summary: outcome})
      )
    );

    const scoped = fixReviewRange(context, 'fix-review-1', fix);
    const prior = JSON.parse(
      context.effects.files.get(scoped.scope?.priorFindingsFile ?? '') ?? '[]'
    ) as {id?: string}[];

    expect(prior.map((entry) => entry.id)).toEqual(['review#1', 'review#2']);
  });

  test('a full run whose fix scope cannot be written keeps the fix range and re-checks', () => {
    const context = contextFor({diffFails: true});

    context.state.findings.push(finding({id: 'review#1', outcome: 'fixed'}));

    const scoped = fixReviewRange(context, 'fix-review-1', fix);

    expect(scoped.range).toBe(`${fix.before}...${fix.after}`);
    expect(
      context.effects.files.get(scoped.scope?.priorFindingsFile ?? '')
    ).toContain('review#1');
    expect(scoped.scope?.isContextMissing).toBe(true);
  });

  test('a protected-path fix review is handed every non-security finding the run holds', () => {
    const context = contextFor({protectedPaths: ['src/a.ts']});

    context.state.findings.push(
      finding({id: 'review#1', outcome: 'refuted'}),
      finding({id: 'review#2', outcome: 'recorded'})
    );

    const scoped = fixReviewRange(context, 'fix-review-1', fix);
    const prior = JSON.parse(
      context.effects.files.get(scoped.scope?.priorFindingsFile ?? '') ?? '[]'
    ) as {id?: string}[];

    expect(scoped.range).toBe(`${BASE}...HEAD`);
    expect(prior.map((entry) => entry.id)).toEqual(['review#1', 'review#2']);
  });

  test.each<[string, World, (string | undefined)[][]]>([
    [
      'of the whole branch is handed no finding carried from the park',
      {protectedPaths: ['src/a.ts']},
      [['review#4', 'new one']],
    ],
    [
      'of the fix commits is handed a carried finding only when fixed, without its id',
      {},
      [
        ['review#4', 'new one'],
        [undefined, 'carried fixed'],
      ],
    ],
    [
      'whose scope cannot be written is handed the same',
      {diffFails: true},
      [
        ['review#4', 'new one'],
        [undefined, 'carried fixed'],
      ],
    ],
  ])('on an accepted park’s rerun, one %s', (_name, world, handed) => {
    const context = contextFor(world);

    context.state.parkedIds = ['review#1', 'review#2', 'review#3'];
    context.state.findings.push(
      finding({id: 'review#1', outcome: 'fixed', summary: 'carried fixed'}),
      finding({id: 'review#2', summary: 'carried open'}),
      finding({id: 'review#3', outcome: 'recorded', summary: 'carried nit'}),
      finding({id: 'review#4', summary: 'new one'})
    );

    const scoped = fixReviewRange(context, 'fix-review-1', fix);
    const prior = JSON.parse(
      context.effects.files.get(scoped.scope?.priorFindingsFile ?? '') ?? '[]'
    ) as {id?: string; summary: string}[];

    expect(prior.map(({id, summary: text}) => [id, text])).toEqual(handed);
  });

  test('a whole-branch review for an unreadable fix scope still re-checks the earlier findings', () => {
    const context = contextFor({diffFails: true});

    context.state.tier = delta();
    context.state.findings.push(finding({id: 'review#1', outcome: 'fixed'}));

    const scoped = fixReviewRange(context, 'fix-review-1', fix);

    expect(scoped.range).toBe(`${BASE}...HEAD`);
    expect(
      context.effects.files.get(scoped.scope?.priorFindingsFile ?? '')
    ).toContain('review#1');
    expect(
      context.effects.files.get(scoped.scope?.contextFile ?? '')
    ).toContain('review every change');
  });

  test('re-reviews the whole branch when the fix touched a protected path', () => {
    expect(
      fixReviewRange(
        contextFor({protectedPaths: ['src/a.ts']}),
        'fix-review-1',
        fix
      )
    ).toEqual({range: `${BASE}...HEAD`});
  });

  test('a run holding a security finding reviews the fix as an unscoped run does', () => {
    const context = contextFor();

    context.state.findings.push(finding({isSecurity: true}));

    expect(fixReviewRange(context, 'fix-review-1', fix)).toEqual({
      range: `${fix.before}...${fix.after}`,
    });
  });

  test('a run holding a security finding still re-reviews the whole branch for a protected path', () => {
    const context = contextFor({protectedPaths: ['src/a.ts']});

    context.state.findings.push(finding({isSecurity: true}));

    expect(fixReviewRange(context, 'fix-review-1', fix)).toEqual({
      range: `${BASE}...HEAD`,
    });
  });

  const wholeBranchTriggers: [string, World][] = [
    ['protected path', {protectedPaths: ['src/a.ts']}],
    ['unreadable fix paths', {namesFail: true}],
  ];

  test.for(
    wholeBranchTriggers.flatMap(([trigger, world]) => [
      ...findingOutcomes
        .filter((outcome) => outcome !== 'refuted')
        .map((outcome) => ({
          handed: ['review#4'],
          name: `${trigger}, ${outcome} security finding`,
          outcome,
          sameFile: 'src/a.ts',
          securityFile: 'src/a.ts',
          world,
        })),
      ...[
        {sameFile: './src/a.ts', securityFile: 'src/a.ts'},
        {sameFile: 'src/a.ts', securityFile: './src/a.ts'},
        {sameFile: 'src//a.ts', securityFile: 'src/a.ts'},
        {sameFile: 'src/a.ts', securityFile: 'b/src/a.ts'},
      ].map((spelling) => ({
        ...spelling,
        handed: ['review#4'],
        name: `${trigger}, security in ${spelling.securityFile}, finding in ${spelling.sameFile}`,
        outcome: 'open' as const,
        world,
      })),
      {
        handed: [],
        name: `${trigger}, security finding naming no file`,
        outcome: 'open' as const,
        sameFile: 'src/a.ts',
        securityFile: '',
        world,
      },
    ])
  )(
    'a whole-branch fix review is handed no finding from a file holding a non-refuted security finding ($name)',
    ({handed, outcome, sameFile, securityFile, world}) => {
      const context = contextFor(world);

      context.state.findings.push(
        finding({file: securityFile, isSecurity: true, outcome}),
        // Neither is marked security; both share the security finding's file.
        finding({file: sameFile, id: 'review#2', summary: 'withheld open'}),
        finding({
          file: sameFile,
          id: 'review#3',
          outcome: 'recorded',
          summary: 'withheld recorded',
        }),
        finding({file: 'src/b.ts', id: 'review#4', summary: 'another file'})
      );

      const scoped = fixReviewRange(context, 'fix-review-1', fix);
      const prior =
        context.effects.files.get(scoped.scope?.priorFindingsFile ?? '') ??
        '[]';

      expect(scoped.range).toBe(`${BASE}...HEAD`);
      expect((JSON.parse(prior) as {id?: string}[]).map(({id}) => id)).toEqual(
        handed
      );
      expect([...context.effects.files.values()].join('\n')).not.toContain(
        'withheld'
      );
    }
  );

  test.each<[string, World]>([
    ['protected path', {protectedPaths: ['src/a.ts']}],
    ['unreadable fix paths', {namesFail: true}],
  ])(
    'a whole-branch fix review in a run holding a security finding is handed only the findings outside its file (%s)',
    (_case, world) => {
      const context = contextFor(world);

      context.state.findings.push(
        finding({isSecurity: true}),
        finding({
          file: 'src/b.ts',
          id: 'review#2',
          outcome: 'refuted',
          summary: 'another file',
        }),
        // Unmarked, but in the security finding's file.
        finding({file: './src/a.ts', id: 'review#3'})
      );

      const scoped = fixReviewRange(context, 'fix-review-1', fix);
      const prior = JSON.parse(
        context.effects.files.get(scoped.scope?.priorFindingsFile ?? '') ?? '[]'
      ) as {id?: string}[];

      expect(scoped.range).toBe(`${BASE}...HEAD`);
      expect(prior.map((entry) => entry.id)).toEqual(['review#2']);
    }
  );

  test('a whole-branch fix review is handed nothing when a security finding names no file', () => {
    const context = contextFor({protectedPaths: ['src/a.ts']});

    context.state.findings.push(
      finding({file: '', isSecurity: true}),
      finding({file: 'src/b.ts', id: 'review#2'})
    );

    expect(fixReviewRange(context, 'fix-review-1', fix)).toEqual({
      range: `${BASE}...HEAD`,
    });
  });

  test('a merge base without the scoped prompt hands a whole-branch fix review no findings', () => {
    const context = contextFor(
      {protectedPaths: ['src/a.ts']},
      {hasDeltaPrompt: false}
    );

    context.state.findings.push(finding({}));

    expect(fixReviewRange(context, 'fix-review-1', fix)).toEqual({
      range: `${BASE}...HEAD`,
    });
  });

  test.each<[string, Finding['outcome'], World]>([
    ['protected path, open', 'open', {protectedPaths: ['src/a.ts']}],
    ['protected path, fixed', 'fixed', {protectedPaths: ['src/a.ts']}],
    ['protected path, refuted', 'refuted', {protectedPaths: ['src/a.ts']}],
    ['unreadable fix paths, open', 'open', {namesFail: true}],
    ['unreadable fix paths, refuted', 'refuted', {namesFail: true}],
  ])(
    'a whole-branch fix review is never handed a security finding (%s)',
    (_case, outcome, world) => {
      const context = contextFor(world);

      context.state.findings.push(finding({isSecurity: true, outcome}));

      expect(fixReviewRange(context, 'fix-review-1', fix)).toEqual({
        range: `${BASE}...HEAD`,
      });
    }
  );

  test('a fix scope that cannot be written re-reviews the whole branch', () => {
    const context = contextFor({diffFails: true});

    context.state.tier = delta();

    expect(fixReviewRange(context, 'fix-review-1', fix)).toEqual({
      range: `${BASE}...HEAD`,
    });
  });

  test('a merge base without the scoped prompt reviews the fix as before', () => {
    expect(
      fixReviewRange(
        contextFor({}, {hasDeltaPrompt: false}),
        'fix-review-1',
        fix
      )
    ).toEqual({range: `${fix.before}...${fix.after}`});
  });
});

describe('the record fields', () => {
  test('a delta run names its ancestor, the head it read and what still stands', () => {
    expect(
      tierFields(
        summary({
          findings: [
            finding({summary: 'kept'}),
            finding({outcome: 'refuted', summary: 'dropped'}),
          ],
          reviewedHead: 'e'.repeat(40),
          tier: delta({prReviewedHead: 'd'.repeat(40)}),
        })
      )
    ).toEqual({
      ancestor: READ,
      findings: [
        {
          category: 'defect',
          failure_scenario: 'f',
          file: 'src/a.ts',
          id: 'review#1',
          outcome: 'open',
          severity: 'Minor',
          summary: 'kept',
        },
      ],
      pr_reviewed: true,
      pr_reviewed_head: 'd'.repeat(40),
      reviewed: true,
      reviewed_head: 'e'.repeat(40),
      tier: 'delta',
    });
  });

  test('carries what a run left standing, never a refuted or disputed finding', () => {
    const fields = tierFields(
      summary({
        findings: [
          finding({outcome: 'recorded', summary: 'recorded'}),
          finding({outcome: 'polish', summary: 'polish'}),
          finding({outcome: 'protected', summary: 'protected'}),
          finding({outcome: 'disputed', summary: 'disputed'}),
          finding({outcome: 'refuted', summary: 'refuted'}),
        ],
        reviewedHead: 'e'.repeat(40),
      })
    );

    expect(fields.findings?.map((entry) => entry.summary)).toEqual([
      'recorded',
      'polish',
      'protected',
    ]);
  });

  test('a run that raised a security finding is not reviewed for the next run', () => {
    const fields = tierFields(
      summary({
        findings: [finding({isSecurity: true})],
        reviewedHead: 'e'.repeat(40),
      })
    );

    expect(fields).toMatchObject({findings: [], reviewed: false, tier: 'full'});
    expect(fields.reviewed_head).toBeUndefined();
  });

  test('the prose tier carries nothing from its seed once the run raised a security finding', () => {
    expect(
      tierFields(
        summary({
          findings: [finding({isSecurity: true})],
          reviewedHead: 'e'.repeat(40),
          tier: delta({tier: 'prose'}),
        })
      ).findings
    ).toEqual([]);
  });

  test.each<[string, boolean, string | undefined, string[]]>([
    ['without a PR review carries', false, undefined, ['the body overclaims']],
    ['with a PR review does not carry', true, 'd'.repeat(40), []],
    [
      'with a PR review whose head was unreadable does not carry',
      true,
      undefined,
      [],
    ],
  ])(
    'a delta %s the PR-body findings its seed left',
    (_kind, hasPrReviewRun, prReviewedHead, expected) => {
      const fields = tierFields(
        summary({
          hasPrReviewRun,
          prReviewedHead,
          reviewedHead: 'e'.repeat(40),
          tier: delta({
            priorFindings: [
              {
                file: 'PR body',
                severity: 'Minor',
                summary: 'the body overclaims',
              },
              {file: 'src/x.ts', severity: 'Minor', summary: 'standing'},
            ],
          }),
        })
      );

      expect(fields.findings?.map((entry) => entry.summary)).toEqual(expected);
    }
  );

  test('the prose tier carries what its seed left', () => {
    expect(
      tierFields(
        summary({reviewedHead: 'e'.repeat(40), tier: delta({tier: 'prose'})})
      ).findings
    ).toEqual([{file: 'src/x.ts', severity: 'Minor', summary: 'standing'}]);
  });

  test('a carried finding the run re-reported is carried once, as its own', () => {
    const plan = delta({
      priorFindings: [
        {
          file: 'src/x.ts',
          id: 'review#4',
          outcome: 'recorded',
          severity: 'Minor',
          summary: 'standing',
        },
      ],
      tier: 'prose',
    });
    const {findings} = tierFields(
      summary({
        findings: [
          finding({
            file: 'src/x.ts',
            id: 'review#4',
            outcome: 'recorded',
            summary: 'standing',
          }),
        ],
        reviewedHead: 'e'.repeat(40),
        tier: plan,
      })
    );

    expect(findings).toHaveLength(1);
    expect(findings?.[0]).toMatchObject({id: 'review#4', outcome: 'recorded'});
  });
});

describe('the summary comment', () => {
  test('lists a carried deferred finding no review re-reported as a Carried row', () => {
    const plan = delta({
      priorFindings: [
        {
          file: 'src/x.ts',
          id: 'review#4',
          outcome: 'deferred',
          severity: 'Minor',
          summary: 'a',
        },
        {
          file: 'src/y.ts',
          id: 'review#5',
          outcome: 'deferred',
          severity: 'Minor',
          summary: 'b',
        },
      ],
      tier: 'prose',
    });
    const comment = renderComment(
      summary({findings: [finding({id: 'review#5'})], tier: plan})
    );

    expect(comment).toContain('<br>Carried · ');
    expect(comment).toContain('class=audit-deferred path=src/x.ts');
    expect(comment).not.toContain('path=src/y.ts');
  });

  test('lists none a delta run with a PR review drops from its record', () => {
    const plan = delta({
      priorFindings: [
        {
          file: PR_BODY_FILE,
          id: 'review#4',
          outcome: 'deferred',
          severity: 'Minor',
          summary: 'a',
        },
      ],
    });
    const key = 'class=audit-deferred path=PR';

    expect(renderComment(summary({tier: plan}))).toContain(key);
    expect(
      renderComment(summary({hasPrReviewRun: true, tier: plan}))
    ).not.toContain(key);
  });
});
