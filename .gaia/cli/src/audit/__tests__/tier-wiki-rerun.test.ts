import {describe, expect, test} from 'vitest';
import {proseSummary} from '../prose-summary.js';
import {publishVerdict} from '../publish.js';
import type {AuditRecord} from '../record.js';
import type {Finding} from '../state.js';
import type {TierPlan} from '../tier.js';
import {
  acceptStopping,
  finding as parkedFinding,
  published,
  RECORDS,
  rerunAcceptedPark,
  stoppingFile,
} from './park-accept-world.js';
import {contextFor, HEAD, summary} from './publish-world.js';
import {
  BASE,
  EARLIER,
  EXECUTED,
  PAGE,
  page,
  plan,
  repositoryClasses,
  WORDING,
} from './tier-wiki-world.js';
import type {Sides, World} from './tier-wiki-world.js';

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

  test('reads the whole branch again when a clean run fixed another finding', () => {
    expect(
      plan({
        files,
        record: {
          findings: [{...defect, outcome: 'fixed'}],
          reason: 'clean',
          reviewed: true,
          tier: 'full',
          verdict: 'clean',
        },
      })
    ).toMatchObject({isWholeBranch: true, tier: 'prose'});
  });

  test('reads the whole branch again once a later run ended clean on a claimed fix', () => {
    const parked: Partial<AuditRecord> = {
      findings: [{...defect, outcome: 'fixed'}],
    };
    const clean = {
      reason: 'clean',
      reviewed: true,
      tier: 'full',
      verdict: 'clean',
    } as const;
    // The clean record a rerun on a person's accepts writes: it reviewed no
    // code and, at the parked head, replaced the record that held the claim.
    const accepted = {...clean, reviewed: false} as const;

    expect(plan({files, record: accepted}).tier).toBe('full');
    expect(plan({files, later: accepted, record: parked}).tier).toBe('full');
    expect(plan({files, later: clean, record: accepted})).toMatchObject({
      tier: 'prose',
    });

    expect(plan({files, later: clean, record: parked})).toMatchObject({
      isWholeBranch: true,
      tier: 'prose',
    });
    expect(plan({files, later: parked, record: clean}).tier).toBe('full');

    // A wording check, of the whole branch or of what changed since a head,
    // reviews no code, so its clean end settles no claimed fix, its own
    // included.
    for (const ancestor of [BASE, EARLIER]) {
      const wordingChecked = {...clean, ancestor, tier: 'prose'} as const;

      expect(plan({files, later: wordingChecked, record: parked}).tier).toBe(
        'full'
      );
      expect(plan({files, record: {...parked, ...wordingChecked}}).tier).toBe(
        'full'
      );
    }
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
    [
      'a parked run only claims to have fixed another finding',
      {findings: [wording, {...defect, outcome: 'fixed'}]},
    ],
    [
      'the park an interrupted run replaced only claims such a fix',
      {
        park: {findings: [{...defect, outcome: 'fixed'}], route: 'default'},
        verdict: 'interrupted',
      },
    ],
    ['the record does not say what stands', {findings: undefined}],
  ])('is audited in full when %s', (_name, record) => {
    expect(plan({files, record}).tier).toBe('full');
  });

  test('reads the whole branch again after a run interrupted before its plan', () => {
    expect(
      plan({
        files,
        record: {reviewed: false, tier: 'full', verdict: 'interrupted'},
      })
    ).toMatchObject({isWholeBranch: true, tier: 'prose'});
  });

  test.each<[string, Finding[], TierPlan['tier']]>([
    ['nothing else', [], 'prose'],
    [
      'a claimed fix to another finding',
      [parkedFinding({id: 'gate#1', outcome: 'fixed', severity: 'Minor'})],
      'full',
    ],
  ])(
    'after accepts end a wording park holding %s',
    async (_name, claims, tier) => {
      const standing = parkedFinding({
        file: PAGE,
        id: 'prose-check#1',
        outcome: 'recorded',
        severity: 'Minor',
        source: 'prose-check',
        summary: wording.summary,
      });
      const effects = published({
        findings: [standing, ...claims],
        isEveryStageRun: true,
        route: 'default',
        stoppingFindings: [standing],
        tier: {
          ancestor: BASE,
          isSpecialistSeed: false,
          isWholeBranch: true,
          paths: [PAGE],
          priorFindings: [],
          reason: 'the whole branch is wiki wording',
          tier: 'prose',
        },
        verdict: 'parked',
      });

      acceptStopping(effects, HEAD, stoppingFile(effects).findings);

      const state = await rerunAcceptedPark(effects);

      publishVerdict(
        contextFor(effects),
        summary({
          accepted: state.accepted,
          findings: state.findings,
          route: 'default',
          tier: state.tier,
        })
      );

      const record = JSON.parse(
        effects.files.get(`${RECORDS}/record-${HEAD}.json`) ?? '{}'
      ) as AuditRecord;

      expect(record.verdict).toBe('clean');
      expect(plan({files, record}).tier).toBe(tier);
    }
  );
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

  test('reviews again what a parked run only claims to have fixed', () => {
    const claimed = {...defect, outcome: 'fixed'} as const;

    expect(
      plan({
        files: {[PAGE]: WORDING},
        record: {
          ...codeReviewed,
          findings: [claimed],
          reason: 'parked',
          verdict: 'parked',
        },
      })
    ).toMatchObject({
      ancestor: EARLIER,
      priorFindings: [claimed],
      tier: 'delta',
    });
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
