import {afterEach, describe, expect, test, vi} from 'vitest';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  finding as fixtureFinding,
  summary,
} from '../../audit/__tests__/comment-fixtures.js';
import {renderFindingsBlock, SUMMARY_MARKER} from '../../audit/comment.js';
import * as runProcess from '../../util/run-process.js';
import {
  AUDIT_DRIVER_AUDITOR,
  auditAreaTag,
  parsePrFindings,
} from '../parse-findings-block.js';
import {run} from '../tally.js';
import {runTally, summaryBody} from './tally-fixtures.js';

// A real summary comment the audit driver posted on a merged pull request.
const DRIVER_COMMENT = readFileSync(
  fileURLToPath(new URL('fixtures/audit-summary-comment.md', import.meta.url)),
  'utf8'
);

const LEGACY_COMMENT = [
  '<!-- gaia-codify:findings:start -->',
  '<!--',
  '{"schema":1,"pr_number":1,"auditor":"ci","findings":[{"finding_class":"holistic/swallowed-error","severity":"major","area_tags":["app"]}]}',
  '-->',
  '<!-- gaia-codify:findings:end -->',
].join('\n');

const parseOne = (
  body: string,
  onReject?: Parameters<typeof parsePrFindings>[1]
): ReturnType<typeof parsePrFindings>['blocks'][number] | undefined =>
  parsePrFindings([body], onReject).blocks[0];

describe('parsePrFindings legacy cutover', () => {
  test('a PR with a driver summary comment reads no legacy block', () => {
    expect(parsePrFindings([LEGACY_COMMENT, DRIVER_COMMENT])).toMatchObject({
      blocks: [{auditor: AUDIT_DRIVER_AUDITOR}],
      isLegacy: false,
    });
  });

  test('a PR with no driver summary comment reads its legacy block', () => {
    expect(parsePrFindings([LEGACY_COMMENT])).toMatchObject({
      blocks: [{auditor: 'ci'}],
      isLegacy: true,
    });
  });
});

describe('parsePrFindings on the audit driver summary comment', () => {
  test.each(['default', 'loop'] as const)(
    'reads back every finding line renderFindingsBlock writes for a %s audit',
    (route) => {
      const onReject = vi.fn();
      const body = `${SUMMARY_MARKER}\n${renderFindingsBlock(
        summary({
          findings: [
            fixtureFinding({category: 'defect', file: '.gaia/cli/src/a.ts'}),
            fixtureFinding({category: 'prose', file: '', severity: 'Minor'}),
          ],
          route,
        })
      )}`;
      const findings = parseOne(body, onReject)?.findings ?? [];

      expect(onReject).not.toHaveBeenCalled();
      expect(
        findings.map(({area_tags, finding_class, severity}) => ({
          area_tags,
          finding_class,
          severity,
        }))
      ).toEqual([
        {
          area_tags: ['.gaia/cli'],
          finding_class: 'audit/defect',
          severity: 'major',
        },
        {area_tags: [], finding_class: 'audit/prose', severity: 'minor'},
      ]);
    }
  );

  test('gives a failing CI check no location, whatever class its line holds', () => {
    const {findings = []} =
      parseOne(
        summaryBody(
          ['ci', 'review'].map((source) =>
            fixtureFinding({
              category: 'holistic/swallowed-error',
              file: 'Vitest',
              source,
            })
          )
        )
      ) ?? {};

    expect(findings.map(({location}) => location?.path)).toEqual([
      undefined,
      'Vitest',
    ]);
  });

  test('reads every finding line with its class, severity and area tag', () => {
    const onReject = vi.fn();
    const parsed = parseOne(DRIVER_COMMENT, onReject);

    expect(onReject).not.toHaveBeenCalled();
    expect(parsed?.auditor).toBe(AUDIT_DRIVER_AUDITOR);

    const findings = parsed?.findings ?? [];

    expect(findings).toHaveLength(15);
    expect(
      findings.filter(
        (finding) =>
          finding.finding_class === 'audit/defect' &&
          finding.severity === 'major'
      )
    ).toHaveLength(14);
    expect(
      findings.filter(
        (finding) =>
          finding.finding_class === 'audit/prose' &&
          finding.severity === 'minor'
      )
    ).toHaveLength(1);
    expect(new Set(findings.flatMap((finding) => finding.area_tags))).toEqual(
      new Set(['.gaia/cli'])
    );
  });

  test('drops a refuted finding and reports a line it cannot read', () => {
    const onReject = vi.fn();
    const body = DRIVER_COMMENT.replace(
      'outcome=fixed category=prose',
      'outcome=refuted category=prose'
    ).replace(
      'severity=Major outcome=fixed category=defect source=review path=.gaia/cli/src/audit/comment.ts',
      'severity=Severe outcome=fixed category=defect source=review path=.gaia/cli/src/audit/comment.ts'
    );
    const findings = parseOne(body, onReject)?.findings ?? [];

    expect(findings).toHaveLength(13);
    expect(
      findings.some((finding) => finding.finding_class === 'audit/prose')
    ).toBe(false);
    expect(onReject).toHaveBeenCalledWith('severity', 'Severe');
  });

  test('ignores a findings span outside a summary comment', () => {
    const body = DRIVER_COMMENT.replace('<!-- gaia-audit-summary -->\n', '');

    expect(parseOne(body)).toBeUndefined();
  });

  test.each([
    ['apps/web/app/routes/index.tsx', 'apps/web'],
    ['packages/lint/src/index.ts', 'packages/lint'],
    ['.gaia/cli/src/codify/tally.ts', '.gaia/cli'],
    ['.github/workflows/ci.yml', '.github/workflows'],
    ['wiki/concepts/Notebook.md', 'wiki'],
    ['apps/README.md', 'apps'],
    ['package.json', '.'],
  ])('tags %s as %s', (filePath, areaTag) => {
    expect(auditAreaTag(filePath)).toBe(areaTag);
  });
});

describe('codify-tally run over driver summary comments', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('findings that share only a category are counted and never a candidate, and a shared root cause is one candidate naming it', () => {
    // The fixture's one `prose` finding becomes one whose review named its cause.
    const comment = DRIVER_COMMENT.replace(
      'category=prose',
      'category=holistic/stale-figure'
    );
    const root = mkdtempSync(path.join(tmpdir(), 'gaia-tally-driver-'));
    const out: string[] = [];

    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      out.push(String(chunk));

      return true;
    });
    vi.spyOn(runProcess, 'runGh').mockReturnValue({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify(
        [4108, 4107, 4106].map((prNumber) => ({
          body: '',
          // Two summary comments with the same findings: each class still
          // counts the PR once.
          comments: [comment, comment].map((body) => ({
            authorAssociation: 'MEMBER',
            body,
          })),
          number: prNumber,
        }))
      ),
    });

    try {
      run([], {
        cwd: root,
        declines: {check: () => ({reason: 'no_decline', status: 'resurface'})},
      });
    } finally {
      rmSync(root, {force: true, recursive: true});
    }

    const printed = JSON.parse(out.join('')) as {
      audited_pr_count: number;
      candidates: {
        area_tags: string[];
        distinct_pr_count: number;
        finding_class: string;
        is_oracle: boolean;
        severity_max: string;
      }[];
      category_counts: {category: string; distinct_pr_count: number}[];
      class_inventory: {finding_class: string}[];
    };

    expect(printed.audited_pr_count).toBe(3);
    expect(printed.candidates).toMatchObject([
      {
        area_tags: ['.gaia/cli'],
        distinct_pr_count: 3,
        finding_class: 'holistic/stale-figure',
        is_oracle: false,
        severity_max: 'minor',
      },
    ]);
    expect(printed.category_counts).toEqual([
      {category: 'defect', distinct_pr_count: 3},
    ]);
    expect(printed.class_inventory.map((entry) => entry.finding_class)).toEqual(
      ['holistic/stale-figure']
    );
  });
});

describe('codify-tally run over a parked run and its clean rerun', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const parked = {
    authorAssociation: 'MEMBER',
    body: summaryBody(
      ['a', 'b', 'c'].map((name) =>
        fixtureFinding({category: 'defect', file: `.gaia/cli/src/${name}.ts`})
      )
    ),
  };
  const clean = {authorAssociation: 'MEMBER', body: summaryBody([])};
  const parkedAt = '2026-01-01T00:00:00Z';
  const cleanAt = '2026-01-02T00:00:00Z';

  test.each([
    {
      name: 'two reviews',
      posts: {
        comments: [],
        reviews: [
          {...parked, submittedAt: parkedAt},
          {...clean, submittedAt: cleanAt},
        ],
      },
    },
    {
      name: 'a comment, then a review',
      posts: {
        comments: [{...parked, createdAt: parkedAt}],
        reviews: [{...clean, submittedAt: cleanAt}],
      },
    },
  ])(
    'the parked run counts its findings once per pull request, posted as $name',
    ({posts}) => {
      const {printed} = runTally({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify(
          [4120, 4121, 4122].map((number) => ({body: '', number, ...posts}))
        ),
      });

      expect(printed.audited_pr_count).toBe(3);
      expect(printed.category_counts).toEqual([
        {category: 'defect', distinct_pr_count: 3},
      ]);
    }
  );

  test('a summary in a review by somebody without write access is not counted', () => {
    const {printed} = runTally({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify([
        {
          body: '',
          comments: [],
          number: 4120,
          reviews: [
            {...parked, authorAssociation: 'NONE', submittedAt: parkedAt},
          ],
        },
      ]),
    });

    expect(printed.audited_pr_count).toBe(0);
  });
});

describe('codify-tally run over an older leftovers heading', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a comment headed `Left in the code after merge:` still counts its findings', () => {
    const comment = DRIVER_COMMENT.replace(
      '<!-- gaia-audit-leftovers:start -->',
      'Left in the code after merge:\n\n<!-- gaia-audit-leftovers:start -->'
    );
    const {printed} = runTally({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify(
        [4108, 4107, 4106].map((prNumber) => ({
          body: '',
          comments: [{authorAssociation: 'MEMBER', body: comment}],
          number: prNumber,
        }))
      ),
    });

    expect(printed.audited_pr_count).toBe(3);
    expect(printed.category_counts).toContainEqual({
      category: 'defect',
      distinct_pr_count: 3,
    });
  });
});
