import {describe, expect, test} from 'vitest';
import {recordedImpacts} from '../accept-history.js';
import {acceptKey} from '../accept.js';
import {descriptionSection} from '../comment-attention.js';
import {parkedDescriptionFindings, parkedRoute} from '../parked-minors.js';
import {
  clean,
  MAJOR,
  publishedRecord,
  raised,
  RECORD,
} from './accept-heads-world.js';
import {summary} from './comment-fixtures.js';
import {HEAD} from './publish-world.js';

describe('the clean record a person’s accepts ended', () => {
  test('keeps each accepted finding’s impact for a later head', () => {
    const effects = publishedRecord({accepted: [MAJOR], verdict: 'clean'});

    expect(
      recordedImpacts({effects, mainRoot: '/main', pr: 12}, HEAD)(MAJOR.finding)
    ).toBe(MAJOR.impact);
  });

  test('keeps apart the impacts of two accepts that share an id', () => {
    const other = {
      ...MAJOR,
      finding: {...MAJOR.finding, summary: 'Z leaks.'},
      impact: 'The handle stays open.',
    };
    const effects = publishedRecord({
      accepted: [MAJOR, other],
      verdict: 'clean',
    });

    expect(
      recordedImpacts({effects, mainRoot: '/main', pr: 12}, HEAD)(other.finding)
    ).toBe(other.impact);
  });
});

test('an interrupted run’s record keeps the impacts of the park it replaced', () => {
  const effects = publishedRecord({verdict: 'interrupted'});
  const {file, id, severity, summary: defect} = MAJOR.finding;

  effects.files.set(
    RECORD,
    JSON.stringify({
      ...(JSON.parse(effects.files.get(RECORD) ?? '{}') as object),
      park: {
        findings: [
          {
            failure_scenario: MAJOR.impact,
            file,
            id,
            severity,
            summary: defect,
          },
        ],
        route: 'default',
      },
    })
  );

  expect(
    recordedImpacts({effects, mainRoot: '/main', pr: 12}, HEAD)(MAJOR.finding)
  ).toBe(MAJOR.impact);
});

describe('the parked run’s flow', () => {
  test.each([
    ['loop', 'loop'],
    ['default', 'default'],
  ] as const)('a record routed %s reads back as %s', (route, expected) => {
    const effects = publishedRecord({verdict: 'parked'});

    effects.files.set(
      RECORD,
      JSON.stringify({
        ...(JSON.parse(effects.files.get(RECORD) ?? '{}') as object),
        route,
      })
    );

    expect(
      parkedRoute({effects, mainRoot: '/main', pr: 12, preAuditHead: HEAD})
    ).toBe(expected);
  });
});

describe('a review that echoes an accept’s key on another defect', () => {
  test('fixing that defect leaves the accepted one’s kept row', () => {
    const scoped = {
      ...MAJOR,
      finding: {...MAJOR.finding, isScopeExceeded: true},
    };

    expect(
      clean(
        [scoped],
        [
          raised({
            id: acceptKey(scoped) ?? '',
            outcome: 'fixed',
            severity: 'Critical',
            summary: 'Z leaks.',
          }),
        ]
      )
    ).toContain('X races Y.<br>Kept by decision');
  });
});

describe('a description finding a narrow run carried', () => {
  test('is listed with this run’s own', () => {
    expect(
      descriptionSection(summary({verdict: 'clean'}), [
        {
          file: 'PR body',
          id: 'review#4',
          outcome: 'recorded',
          severity: 'Major',
          summary: 'The body claims a compatible migration.',
        },
      ]).join('\n')
    ).toContain('The body claims a compatible migration.');
  });
});

describe('the parked run’s description findings', () => {
  test('come back under their recorded outcome', () => {
    const effects = publishedRecord({verdict: 'parked'});
    const record = JSON.parse(effects.files.get(RECORD) ?? '{}') as {
      findings?: unknown[];
    };

    effects.files.set(
      RECORD,
      JSON.stringify({
        ...record,
        findings: [
          ...(record.findings ?? []),
          {
            file: 'PR body',
            id: 'review#4',
            outcome: 'recorded',
            severity: 'Major',
            summary: 'The body claims a compatible migration.',
          },
        ],
      })
    );

    expect(
      parkedDescriptionFindings({
        effects,
        mainRoot: '/main',
        pr: 12,
        preAuditHead: HEAD,
      })
    ).toMatchObject([{file: 'PR body', id: 'review#4', outcome: 'recorded'}]);
  });
});
