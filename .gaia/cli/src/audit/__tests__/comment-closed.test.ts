/** The rows of a finished run's summary: one for each finding, with those it fixed where no tool takes one for open. */
import {describe, expect, test} from 'vitest';
import {attributeBody} from '../../residue/attribution.js';
import {residueText} from '../../residue/leftovers.js';
import {renderComment} from '../comment.js';
import {findingOutcomes} from '../state.js';
import type {Finding, Leftover} from '../state.js';
import {finding, summary} from './comment-fixtures.js';
import {FIX} from './finding-threads-world.js';

const RESIDUALS = '### Residuals (found, not fixed)';

const FINDINGS = findingOutcomes.map((outcome, index): Finding =>
  finding({
    id: `review#${index}`,
    line: index + 1,
    outcome,
    summary: `Problem ${outcome}. Fix: repair it.`,
    ...(outcome === 'fixed' && {fixCommit: FIX}),
  })
);

// What a clean run settles: no finding stays open, and each one left in the
// code is a leftover.
const settled = (): {findings: Finding[]; leftovers: Leftover[]} => {
  const findings = FINDINGS.filter(({outcome}) => outcome !== 'open');

  return {
    findings,
    leftovers: findings
      .filter(({outcome}) =>
        ['polish', 'protected', 'recorded', 'scope-exceeded'].includes(outcome)
      )
      .map(({file, line = 0, outcome, severity, summary: words}) => ({
        class: `audit-${outcome}`,
        line,
        path: file,
        severity,
        summary: words,
      })),
  };
};

const rowsOf = (text: string, {outcome}: Finding): number =>
  text.split('\n').filter((line) => line.includes(`· Problem ${outcome}.`))
    .length;

test.each(['clean', 'interrupted', 'parked'] as const)(
  'a %s run gives every finding one row, its details folded',
  (verdict) => {
    const parts = verdict === 'clean' ? settled() : {findings: FINDINGS};
    const text = renderComment(
      summary({
        ...parts,
        stoppingFindings:
          verdict === 'parked' ?
            FINDINGS.filter(({outcome}) => outcome === 'open')
          : [],
        verdict,
      })
    );

    for (const each of parts.findings) {
      expect([each.outcome, rowsOf(text, each)]).toEqual([each.outcome, 1]);
    }

    expect(
      text.match(/<details><summary>Impact and suggested fix<\/summary>/g)
    ).toHaveLength(parts.findings.length);
  }
);

const longSummary = (outcome: string): string =>
  `Problem ${outcome}. Second of ${outcome}. Third of ${outcome}. Fix: Repair ${outcome}.`;

test.each(['clean', 'parked'] as const)(
  'a %s run’s rows hold every sentence of a finding that also gives an impact and a requirement',
  (verdict) => {
    const {findings, leftovers} =
      verdict === 'clean' ? settled() : {findings: FINDINGS, leftovers: []};
    const requirement = {id: 'R1', text: 'Keep it.'};
    const text = renderComment(
      summary({
        findings: findings.map((each) => ({
          ...each,
          failureScenario: 'It throws.',
          requirement,
          summary: longSummary(each.outcome),
        })),
        leftovers: leftovers.map((each) => ({
          ...each,
          impact: 'It throws.',
          requirement: requirement.text,
          summary: longSummary(each.class.replace('audit-', '')),
        })),
        verdict,
      })
    );

    for (const {outcome} of findings) {
      expect(
        text.split(`Second of ${outcome}. Third of ${outcome}.`)
      ).toHaveLength(2);
    }
  }
);

test.each<[string, Parameters<typeof summary>[0]]>([
  [
    'refuted, which a run stopped on',
    {
      findings: [FINDINGS[2]!],
      stoppingFindings: [FINDINGS[2]!],
      verdict: 'parked',
    },
  ],
  [
    'an earlier accept settled',
    {findings: [{...FINDINGS[0]!, echoedAccept: 'The old words.'}]},
  ],
  [
    'refuted, which a person accepted',
    {
      accepted: [
        {
          finding: {...FINDINGS[1]!, line: 2, number: 1},
          reason: 'by design',
        },
      ],
      findings: [FINDINGS[1]!],
    },
  ],
])('a finding %s has that list’s row alone', (_case, overrides) => {
  const text = renderComment(summary(overrides));

  expect(text.match(/· Problem /g)).toHaveLength(1);
});

describe('a fixed finding', () => {
  const text = renderComment(summary(settled()));
  const start = text.indexOf('<details><summary>Fixed: 1 finding</summary>');
  const end = text.indexOf('\n\n</details>\n', start);

  test('sits in a collapsed group with the commit that fixed it', () => {
    expect(start).toBeGreaterThan(-1);
    expect(text.slice(start, end)).toContain(
      `· Problem fixed.<br>Fixed in ${FIX}`
    );
  });

  test('is outside the list the merge question counts, and before the spans tools read', () => {
    expect(end).toBeGreaterThan(start);
    expect(end).toBeLessThan(text.indexOf(RESIDUALS));
    expect(end).toBeLessThan(
      text.indexOf('<!-- gaia-audit-leftovers:start -->')
    );
    expect(text.slice(start, end)).not.toContain('gaia-debt-key');
  });

  test('is never offered for triage, and what is left is', () => {
    const {entries, malformed} = attributeBody(
      residueText('', [{authorAssociation: 'OWNER', body: text}])
    );

    expect(malformed).toEqual([]);
    expect(entries.map(({failure_mode: mode}) => mode)).toEqual(
      ['deferred', 'recorded', 'polish', 'protected', 'scope-exceeded'].map(
        (outcome) =>
          expect.stringContaining(`Problem ${outcome}.`) as unknown as string
      )
    );
  });
});

test('a security finding the run fixed is a count alone', () => {
  const text = renderComment(
    summary({findings: [finding({isSecurity: true, summary: 'Leaks it.'})]})
  );

  expect(text).toContain('Diverted security findings: 1');
  expect(text).not.toContain('Leaks it');
  expect(text).not.toContain('<summary>Fixed');
});
