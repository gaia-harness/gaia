/** What a record keeps of the one it replaces at the same head, and that only the choice of a later run's plan reads it. */
import {describe, expect, test} from 'vitest';
import type {AuditSummary} from '../comment.js';
import {parkedIds, parkedMinors, parkedStanding} from '../parked-minors.js';
import {proseSummary} from '../prose-summary.js';
import {publishVerdict} from '../publish.js';
import type {AuditRecord} from '../record.js';
import type {Finding} from '../state.js';
import {wholeBranchPlan} from '../tier-wiki.js';
import type {TierPlan} from '../tier.js';
import {fakeEffects} from './fake-effects.js';
import type {FakeEffects} from './fake-effects.js';
import {flowContext} from './fix-world.js';
import {finding, github, RECORDS} from './park-accept-world.js';
import {contextFor, FOLDER, HEAD, summary} from './publish-world.js';
import {PAGE, plan, WORDING} from './tier-wiki-world.js';

const RECORD = `${RECORDS}/record-${HEAD}.json`;

type Run = Partial<AuditSummary>;

const publishEach = (runs: readonly Run[]): FakeEffects => {
  const effects = fakeEffects({onRun: github});

  for (const run of runs) publishVerdict(contextFor(effects), summary(run));

  return effects;
};

const recordOf = (effects: FakeEffects): AuditRecord =>
  JSON.parse(effects.files.get(RECORD) ?? '{}') as AuditRecord;

const FULL_REVIEW = {reviewedHead: HEAD} as const;

const claimed: Run = {
  findings: [finding({outcome: 'fixed'})],
  verdict: 'parked',
};
const standing: Run = {
  findings: [finding({outcome: 'open'})],
  verdict: 'parked',
};
const wordingLeft: Run = {
  findings: [
    finding({
      outcome: 'recorded',
      severity: 'Minor',
      summary: proseSummary({criterion: 'truthful', fix: 'y', text: 'x'}),
    }),
  ],
  verdict: 'parked',
};
const reviewedLeaving = (outcome: Finding['outcome']): Run => ({
  findings: [finding({outcome, severity: 'Minor'})],
  reviewedHead: HEAD,
  verdict: 'clean',
});
const interrupted: Run = {verdict: 'interrupted'};
// What a rerun that a person's accepts end publishes.
const accepted: Run = {verdict: 'clean'};

// A `prose` tier alone does not show the wiki wording route is open: a clean
// reviewed record also seeds an ordinary narrow plan of that tier.
const routed = (
  tier: TierPlan['tier']
): {isWholeBranch?: true; tier: TierPlan['tier']} =>
  tier === 'prose' ? {isWholeBranch: true, tier} : {tier};

describe('a run that writes its record over an earlier one at the same head', () => {
  // The rule: what the earlier run left that is not about wording, fixed or
  // standing, still counts until a later run ends clean and reviews code. A
  // clean code review also settles its own fixes and what it replaced.
  test.each<[string, Run[], TierPlan['tier']]>([
    ['accepts over a claimed fix', [claimed, accepted], 'full'],
    ['accepts over a standing finding', [standing, accepted], 'full'],
    ['accepts over wording alone', [wordingLeft, accepted], 'prose'],
    ['an interruption over a claimed fix', [claimed, interrupted], 'full'],
    ['an interruption over wording alone', [wordingLeft, interrupted], 'prose'],
    [
      'an interruption over accepts over a claimed fix',
      [claimed, accepted, interrupted],
      'full',
    ],
    [
      'accepts over two interruptions over a claimed fix',
      [claimed, interrupted, interrupted, accepted],
      'full',
    ],
    [
      'a clean code review over a claimed fix',
      [claimed, {...accepted, ...FULL_REVIEW}],
      'prose',
    ],
    [
      'an interruption over a clean code review',
      [claimed, {...accepted, ...FULL_REVIEW}, interrupted],
      'prose',
    ],
    [
      'an interruption over a clean code review that fixed a finding',
      [reviewedLeaving('fixed'), interrupted],
      'prose',
    ],
    [
      'an interruption over a clean code review that left a finding standing',
      [reviewedLeaving('recorded'), interrupted],
      'full',
    ],
    [
      'a clean code review over what an earlier one left standing',
      [reviewedLeaving('recorded'), {...accepted, ...FULL_REVIEW}],
      'prose',
    ],
  ])('%s', (_name, runs, tier) => {
    const record = recordOf(publishEach(runs));

    expect(plan({files: {[PAGE]: WORDING}, record})).toMatchObject(
      routed(tier)
    );
  });

  // The rule: replacing a clean code review's record keeps that the review
  // happened, so it still settles what an earlier head left.
  test.each<[string, Run]>([
    [
      'a wording check',
      {
        ...FULL_REVIEW,
        tier: wholeBranchPlan(HEAD, {reason: 'wording'}),
        verdict: 'clean',
      },
    ],
    ['an interruption', interrupted],
  ])(
    'still counts a clean code review whose record %s replaces',
    (_name, run) => {
      const effects = publishEach([{...accepted, ...FULL_REVIEW}, run]);
      const reviewed = recordOf(effects);
      const earlier: Partial<AuditRecord> = {
        findings: [
          {
            file: PAGE,
            id: 'review#1',
            outcome: 'open',
            severity: 'Minor',
            summary: 'it breaks',
          },
        ],
        written_at: '2000-01-01T00:00:00.000Z',
      };

      expect(
        plan({files: {[PAGE]: WORDING}, later: reviewed, record: earlier})
      ).toMatchObject(routed('prose'));
    }
  );

  // The rule: a record that could not be read may have left any finding, so it
  // counts until a code review ends clean.
  test.each<[string, Run[], TierPlan['tier']]>([
    ['an interruption', [interrupted], 'full'],
    ['an interruption, then another', [interrupted, interrupted], 'full'],
    ['a clean code review', [{...accepted, ...FULL_REVIEW}], 'prose'],
  ])('replaces an unreadable record with %s', (_name, runs, tier) => {
    const effects = fakeEffects({onRun: github});

    effects.files.set(RECORD, '{"pr": 12, "unknown": true}');

    for (const run of runs) publishVerdict(contextFor(effects), summary(run));

    expect(
      plan({files: {[PAGE]: WORDING}, record: recordOf(effects)})
    ).toMatchObject(routed(tier));
  });

  // The rule: a record from an older driver that names no findings or no tier
  // does not say what its run left, so it counts as an unreadable one does. One
  // that names no tier also leaves the security history unknown, and no review
  // clears that.
  test.each<[string, 'findings' | 'tier', Run[], TierPlan['tier']]>([
    ['findings, with an interruption', 'findings', [interrupted], 'full'],
    ['tier, with an interruption', 'tier', [interrupted], 'full'],
    [
      'findings, with a clean code review',
      'findings',
      [{...accepted, ...FULL_REVIEW}],
      'prose',
    ],
    [
      'tier, with a clean code review',
      'tier',
      [{...accepted, ...FULL_REVIEW}],
      'full',
    ],
    [
      'tier, with an interruption and then a clean code review',
      'tier',
      [interrupted, {...accepted, ...FULL_REVIEW}],
      'full',
    ],
  ])('replaces a record that names no %s', (_name, omitted, runs, tier) => {
    const effects = publishEach([{verdict: 'parked'}]);
    const older = {...recordOf(effects), [omitted]: undefined};

    effects.files.set(RECORD, JSON.stringify(older));

    for (const run of runs) publishVerdict(contextFor(effects), summary(run));

    expect(
      plan({files: {[PAGE]: WORDING}, record: recordOf(effects)})
    ).toMatchObject(routed(tier));
  });

  test('keeps each finding once however many runs are interrupted', () => {
    const runs = [claimed, interrupted, interrupted, interrupted];

    expect(recordOf(publishEach(runs)).replaced_findings).toHaveLength(1);
  });

  // A stale stopping file, and the comment a park replaces, come from the
  // earlier run itself, so both sides publish over one that left nothing or
  // left the findings.
  test.each<[string, Run]>([
    ['a clean run', accepted],
    ['a parked run', {verdict: 'parked'}],
  ])('publishes nothing else of them in %s', (_name, later) => {
    const over = publishEach([standing, later]);
    const without = publishEach([{...standing, findings: []}, later]);
    const {replaced_findings: replaced, ...record} = recordOf(over);

    expect(replaced).toHaveLength(1);
    expect(record).toEqual(recordOf(without));
    expect(over.files.get(`${FOLDER}/pr-comment.md`)).toBe(
      without.files.get(`${FOLDER}/pr-comment.md`)
    );
  });

  test('hands none of them to a rerun after an accepted park', () => {
    const effects = publishEach([standing, {verdict: 'parked'}]);
    const context = flowContext(
      effects,
      async () => {
        throw new Error('no model call');
      },
      {pr: 12, preAuditHead: HEAD}
    );

    expect(recordOf(effects).replaced_findings).toHaveLength(1);
    expect(parkedIds(context)).toEqual([]);
    expect(parkedMinors(context)).toEqual([]);
    expect(parkedStanding(context)).toEqual([]);
  });
});
