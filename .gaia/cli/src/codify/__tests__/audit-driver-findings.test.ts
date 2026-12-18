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

  test('a driver category recurring on three merged pull requests is a candidate', () => {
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
          comments: [DRIVER_COMMENT, DRIVER_COMMENT].map((body) => ({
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
    };

    expect(printed.audited_pr_count).toBe(3);
    expect(
      new Set(printed.candidates.map((candidate) => candidate.finding_class))
    ).toEqual(new Set(['audit/defect', 'audit/prose']));
    expect(
      printed.candidates.find(
        (candidate) => candidate.finding_class === 'audit/defect'
      )
    ).toMatchObject({
      area_tags: ['.gaia/cli'],
      distinct_pr_count: 3,
      is_oracle: false,
      severity_max: 'major',
    });
  });

  test('a comment headed `Left in the code after merge:` still counts its findings', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'gaia-tally-driver-'));
    const out: string[] = [];
    const comment = DRIVER_COMMENT.replace(
      '<!-- gaia-audit-leftovers:start -->',
      'Left in the code after merge:\n\n<!-- gaia-audit-leftovers:start -->'
    );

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
          comments: [{authorAssociation: 'MEMBER', body: comment}],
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

    expect(JSON.parse(out.join(''))).toMatchObject({
      audited_pr_count: 3,
      candidates: expect.arrayContaining([
        expect.objectContaining({
          distinct_pr_count: 3,
          finding_class: 'audit/defect',
        }),
      ]),
    });
  });
});

const EDITED_PR_NUMBERS = [4120, 4121, 4122] as const;

const summaryBody = (findings: ReturnType<typeof fixtureFinding>[]): string =>
  `${SUMMARY_MARKER}\n${renderFindingsBlock(summary({findings}))}`;

// Run 1 parked on three Major findings; run 2, on the fixed head, was clean
// and replaced the body.
const PARKED_BODY = summaryBody(
  ['a', 'b', 'c'].map((name) =>
    fixtureFinding({category: 'defect', file: `.gaia/cli/src/${name}.ts`})
  )
);
const CLEAN_BODY = summaryBody([]);

// The merged-PR window: each PR's summary comment now holds the clean body.
const EDITED_WINDOW: runProcess.ProcessResult = {
  exitCode: 0,
  stderr: '',
  stdout: JSON.stringify(
    EDITED_PR_NUMBERS.map((prNumber) => ({
      body: '',
      comments: [
        {
          authorAssociation: 'MEMBER',
          body: CLEAN_BODY,
          id: `IC_${prNumber}`,
          includesCreatedEdit: true,
        },
        // Never edited, so it has no earlier body to read.
        {
          authorAssociation: 'MEMBER',
          body: CLEAN_BODY,
          id: `IC_unedited_${prNumber}`,
          includesCreatedEdit: false,
        },
      ],
      number: prNumber,
    }))
  ),
};

const runEditedTally = (history: runProcess.ProcessResult) => {
  const root = mkdtempSync(path.join(tmpdir(), 'gaia-tally-history-'));
  const out: string[] = [];

  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out.push(String(chunk));

    return true;
  });
  const gh = vi
    .spyOn(runProcess, 'runGh')
    .mockImplementation((args) =>
      args[0] === 'api' ? history : EDITED_WINDOW
    );

  try {
    run([], {
      cwd: root,
      declines: {check: () => ({reason: 'no_decline', status: 'resurface'})},
    });
  } finally {
    rmSync(root, {force: true, recursive: true});
  }

  return {
    gh,
    printed: JSON.parse(out.join('')) as {
      audited_pr_count: number;
      candidates: {distinct_pr_count: number; finding_class: string}[];
      gh_ok: boolean;
    },
  };
};

describe('codify-tally run over an edited summary comment', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a parked run the clean rerun edited over still counts its findings, once per pull request', () => {
    const {gh, printed} = runEditedTally({
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({
        data: {
          nodes: EDITED_PR_NUMBERS.map((prNumber) => ({
            id: `IC_${prNumber}`,
            // Newest first: the clean rerun's edit, then the parked original.
            userContentEdits: {
              nodes: [{diff: CLEAN_BODY}, {diff: PARKED_BODY}, {diff: null}],
            },
          })),
        },
      }),
    });

    expect(gh.mock.calls.find(([args]) => args[0] === 'api')?.[0]).toEqual(
      expect.arrayContaining(EDITED_PR_NUMBERS.map((n) => `ids[]=IC_${n}`))
    );
    expect(
      gh.mock.calls.flatMap(([args]) =>
        args.filter((argument) => argument.includes('IC_unedited'))
      )
    ).toEqual([]);
    expect(printed.gh_ok).toBe(true);
    expect(printed.audited_pr_count).toBe(3);
    expect(printed.candidates).toMatchObject([
      {distinct_pr_count: 3, finding_class: 'audit/defect'},
    ]);
  });

  test('a history read that fails reports gh_ok false rather than counting only the last runs', () => {
    const {printed} = runEditedTally({
      exitCode: 1,
      stderr: 'HTTP 502',
      stdout: '',
    });

    expect(printed.gh_ok).toBe(false);
    expect(printed.audited_pr_count).toBe(0);
  });
});
