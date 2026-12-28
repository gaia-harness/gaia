import {describe, expect, test} from 'vitest';
import {
  BUILD_COST_END,
  BUILD_COST_START,
  withBuildCost,
} from '../build-cost.js';
import {
  scrubForGitHub,
  SUMMARY_MARKER,
  UNCHECKED_TEXT_PLACEHOLDER,
} from '../comment.js';
import {PARK_COMMENT_MARKER} from '../publish-comments.js';
import {statusDescription} from '../publish-status.js';
import {publishVerdict, writeRecord} from '../publish.js';
import {recordDirectory} from '../record.js';
import type {AuditRecord} from '../record.js';
import type {Finding} from '../state.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import {
  contextFor,
  DRIVER,
  FOLDER,
  githubAt,
  HEAD,
  isGh,
  parkDetail,
  summary,
} from './publish-world.js';

const record = (overrides: Partial<AuditRecord> = {}): AuditRecord => ({
  audit_folder: FOLDER,
  base: 'b'.repeat(40),
  driver: DRIVER,
  head: HEAD,
  pr: 12,
  reason: '',
  route: 'specialist',
  route_reason: 'default',
  schema: 1,
  verdict: 'clean',
  written_at: '2026-12-06T00:00:00.000Z',
  ...overrides,
});

describe('writeRecord', () => {
  test('writes record-<head>.json under the protected directory', () => {
    const effects = fakeEffects();
    const file = writeRecord(effects, '/main', record());

    expect(file).toBe(`${recordDirectory('/main')}/record-${HEAD}.json`);
    expect(recordDirectory('/main')).toBe('/main/.gaia/local/protected/audit');
    expect(JSON.parse(effects.files.get(file) ?? '')).toEqual(record());
  });

  test.each<[string, Record<string, unknown>, string]>([
    ['a short head', {head: 'abc'}, 'head'],
    ['an unknown verdict', {verdict: 'passed'}, 'verdict'],
    ['an extra field', {extra: true}, 'extra'],
    ['a non-positive PR', {pr: 0}, 'pr'],
  ])('refuses %s', (_title, overrides, field) => {
    expect(() =>
      writeRecord(fakeEffects(), '/main', {
        ...record(),
        ...overrides,
      })
    ).toThrow(field);
  });
});

describe('scrubForGitHub', () => {
  test('replaces the worktree path before the main checkout path, then every hit the scan reports', () => {
    const effects = fakeEffects({
      onRun: () => ok('line 1: .notebook/research/secret-topic\n'),
    });
    const text =
      'see /main/.claude/worktrees/x/src/a.ts and /main/b.ts and .notebook/research/secret-topic';

    expect(scrubForGitHub(contextFor(effects), text)).toBe(
      'see [local path]/src/a.ts and [local path]/b.ts and [local path]'
    );
    expect(effects.runs[0]?.options?.input).not.toContain('/main/');
  });

  const withheld = UNCHECKED_TEXT_PLACEHOLDER;

  test('a scan that cannot run withholds the text and is logged', () => {
    const effects = fakeEffects({
      onRun: () => ({exitCode: 2, stderr: 'boom', stdout: ''}),
    });

    expect(
      scrubForGitHub(contextFor(effects), 'at /main/x and .notebook/topic')
    ).toBe(withheld);
    expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
      'scrub-scan-failed'
    );
  });

  test('a scan that exits 1 with no hit it can parse never ran, so the text is withheld', () => {
    const effects = fakeEffects({
      onRun: () => ({exitCode: 1, stderr: '', stdout: ''}),
    });

    expect(scrubForGitHub(contextFor(effects), 'at .notebook/topic')).toBe(
      withheld
    );
  });

  test('a withheld text keeps its leading marker line, so a later run still collapses it as a summary', () => {
    const effects = fakeEffects({
      onRun: () => ({exitCode: 2, stderr: 'boom', stdout: ''}),
    });

    expect(
      scrubForGitHub(
        contextFor(effects),
        `${SUMMARY_MARKER}\n**Audit clean** at .notebook/topic\n`
      )
    ).toBe(`${SUMMARY_MARKER}\n${withheld}\n`);
  });

  test('a scan cut off at its deadline runs bounded, withholds the text and is logged', () => {
    const effects = fakeEffects({
      onRun: () => ({exitCode: 124, stderr: 'timed out after 60s', stdout: ''}),
    });

    expect(scrubForGitHub(contextFor(effects), 'at /main/x')).toBe(withheld);
    expect(effects.runs[0]?.args[2]).toBe('bounded-run');
    expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
      'timed out after 60s'
    );
  });
});

describe('withBuildCost', () => {
  const block = `${BUILD_COST_START}\nnew\n${BUILD_COST_END}`;

  test('appends the block once to a body without one', () => {
    expect(withBuildCost('Body.\n', block)).toBe(`Body.\n\n${block}\n`);
  });

  test('replaces an existing block in place and keeps the text around it', () => {
    const body = `Top.\n\n${BUILD_COST_START}\nold\n${BUILD_COST_END}\n\nBottom.`;

    expect(withBuildCost(body, block)).toBe(`Top.\n\n${block}\n\nBottom.`);
    expect(withBuildCost(withBuildCost(body, block), block)).toBe(
      `Top.\n\n${block}\n\nBottom.`
    );
  });
});

test('statusDescription stays under the GitHub limit', () => {
  expect(
    statusDescription({
      gaiaVersion: '2.4.0',
      head: HEAD,
      reason: '',
      verdict: 'clean',
    })
  ).toBe('2.4.0 audit clean aaaaaaaaa');
  expect(
    statusDescription({
      gaiaVersion: '2.4.0',
      head: HEAD,
      reason: 'x'.repeat(300),
      verdict: 'parked',
    })
  ).toHaveLength(139);
});

describe('publishVerdict', () => {
  test('clean: record, comment, status success and ready; no park', () => {
    const effects = fakeEffects({onRun: githubAt(HEAD)});
    const published = publishVerdict(contextFor(effects), summary());

    expect(published.verdict).toBe('clean');
    expect(
      effects.files.get(`/main/.gaia/local/protected/audit/record-${HEAD}.json`)
    ).toContain('"verdict": "clean"');
    expect(
      effects.files.get(`${FOLDER}/pr-comment.md`)?.startsWith(SUMMARY_MARKER)
    ).toBe(true);
    expect(
      effects.runs.find((run) => run.args.includes('context=GAIA-Audit'))?.args
    ).toContain('state=success');
    expect(effects.runs.some((run) => isGh(run, 'pr', 'ready'))).toBe(true);
    expect(
      effects.runs.some((run) =>
        run.args.some((arg) => arg.endsWith('autonomy-park.sh'))
      )
    ).toBe(false);
  });

  test('clean with a withheld summary: the publish fails, the record stays parked, no status or ready', () => {
    const answers = githubAt(HEAD);
    const effects = fakeEffects({
      onRun: (call) =>
        call.args.some((arg) => arg.endsWith('machine-local-ref-lib.sh')) ?
          {exitCode: 2, stderr: 'boom', stdout: ''}
        : answers(call),
    });

    expect(() => publishVerdict(contextFor(effects), summary())).toThrow(
      'the clean verdict was not recorded'
    );
    expect(
      effects.files.get(`/main/.gaia/local/protected/audit/record-${HEAD}.json`)
    ).toContain('"verdict": "parked"');
    expect(
      effects.runs.some((run) => run.args.includes('context=GAIA-Audit'))
    ).toBe(false);
    expect(effects.runs.some((run) => isGh(run, 'pr', 'ready'))).toBe(false);
  });

  test('clean when only the link render is withheld: it publishes, and the folder keeps the posted summary', () => {
    const answers = githubAt(HEAD);
    let scans = 0;
    const effects = fakeEffects({
      onRun: (call) => {
        if (
          !call.args.some((arg) => arg.endsWith('machine-local-ref-lib.sh'))
        ) {
          return answers(call);
        }

        scans += 1;

        return scans === 1 ? ok('') : {exitCode: 2, stderr: 'boom', stdout: ''};
      },
    });
    const context = contextFor(effects);

    publishVerdict(
      {
        ...context,
        threads: {
          postSummary: (_effects, {render}) => {
            const posted = render(() => undefined);

            render(() => undefined);

            return posted.isWithheld;
          },
        },
      },
      summary()
    );

    const kept = effects.files.get(`${FOLDER}/pr-comment.md`);

    expect(kept).toContain(SUMMARY_MARKER);
    expect(kept).not.toContain(UNCHECKED_TEXT_PLACEHOLDER);
  });

  test('clean with a withheld summary: the earlier park comment is still deleted', () => {
    const answers = githubAt(HEAD);
    const effects = fakeEffects({
      onRun: (call) => {
        if (call.args.some((arg) => arg.endsWith('machine-local-ref-lib.sh'))) {
          return {exitCode: 2, stderr: 'boom', stdout: ''};
        }

        if (isGh(call, 'api', 'user')) return ok('someone\n');

        if (
          argvOf(call).some((argument) =>
            argument.includes(PARK_COMMENT_MARKER)
          )
        ) {
          return ok('4242\n');
        }

        return answers(call);
      },
    });

    expect(() => publishVerdict(contextFor(effects), summary())).toThrow(
      'the clean verdict was not recorded'
    );
    expect(effects.runs.map(argvOf)).toContainEqual([
      'gh',
      'api',
      '--method',
      'DELETE',
      'repos/o/r/issues/comments/4242',
    ]);
  });

  test('the record carries the run cost the summary prices', () => {
    const effects = fakeEffects({onRun: githubAt(HEAD)});

    publishVerdict(
      contextFor(effects),
      summary({
        pricedCalls: [
          {costUsd: 1.234, model: 'claude-opus-5-5'},
          {costUsd: 0.5, model: 'claude-sonnet-5-5'},
        ],
      })
    );
    expect(
      JSON.parse(
        effects.files.get(
          `/main/.gaia/local/protected/audit/record-${HEAD}.json`
        ) ?? '{}'
      )
    ).toMatchObject({cost_usd: 1.73});
  });

  test('a PR head that moved turns clean into a park with the reason', () => {
    const effects = fakeEffects({onRun: githubAt('c'.repeat(40))});
    const published = publishVerdict(contextFor(effects), summary());

    expect(published.verdict).toBe('parked');
    expect(published.reason).toBe(
      'the PR head ccccccccc is not the audited head'
    );
    expect(
      effects.runs.find((run) => run.args.includes('context=GAIA-Audit'))?.args
    ).toEqual(
      expect.arrayContaining([
        'state=failure',
        `repos/o/r/statuses/${'c'.repeat(40)}`,
      ])
    );
    expect(
      effects.runs.find((run) =>
        run.args.some((arg) => arg.endsWith('autonomy-park.sh'))
      )?.args
    ).toEqual(expect.arrayContaining(['--reason', 'audit', '--pr', '12']));
  });

  test('a park on a moved PR head keeps its own reason', () => {
    const effects = fakeEffects({onRun: githubAt('c'.repeat(40))});
    const published = publishVerdict(
      contextFor(effects),
      summary({reason: 'the prose fix left 2 unfixed', verdict: 'parked'})
    );

    expect(published.reason).toContain('the prose fix left 2 unfixed');
    // The summary opens its sentence with the reason, capitalized.
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toContain(
      'The prose fix left 2 unfixed'
    );

    const events = (effects.files.get(`${FOLDER}/events.jsonl`) ?? '')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as {kind: string; reason?: string});

    expect(events.find(({kind}) => kind === 'published')?.reason).toContain(
      'the prose fix left 2 unfixed'
    );
  });

  test('a long reason on a moved PR head does not cut the mismatch from the status', () => {
    const effects = fakeEffects({onRun: githubAt('c'.repeat(40))});

    publishVerdict(
      contextFor(effects),
      summary({
        reason: `the prose fix left 2 unfixed: ${'long detail '.repeat(20)}`,
        stoppingFindings: [{id: 'review#1'} as Finding],
        verdict: 'parked',
      })
    );

    expect(
      effects.runs.find((run) => run.args.includes('context=GAIA-Audit'))?.args
    ).toContainEqual(
      expect.stringMatching(
        /^description=parked: the prose fix.*; not the audited head, no finding listed to accept$/u
      )
    );
  });

  test('a long reason on a moved PR head does not cut the mismatch from the park detail', () => {
    const effects = fakeEffects({onRun: githubAt('c'.repeat(40))});

    publishVerdict(
      contextFor(effects),
      summary({
        reason: `the prose fix left many unfixed: ${'long detail '.repeat(200)}`,
        stoppingFindings: [{id: 'review#1'} as Finding],
        verdict: 'parked',
      })
    );

    const park = effects.runs.find((run) =>
      run.args.some((arg) => arg.endsWith('autonomy-park.sh'))
    );
    const detail = park?.args[park.args.indexOf('--detail') + 1];

    expect(detail).toContain('is not the audited head');
    expect(detail).toContain(
      'run the audit again once the PR head is the audited head'
    );
    expect(detail).toContain('the prose fix left many unfixed');
    expect(detail?.startsWith('the prose fix left many unfixed')).toBe(true);
  });

  test('a park on a moved PR head says its stopping findings are not listed', () => {
    const effects = fakeEffects({onRun: githubAt('c'.repeat(40))});
    const published = publishVerdict(
      contextFor(effects),
      summary({
        reason: 'the prose fix left 2 unfixed',
        stoppingFindings: [{id: 'review#1'} as Finding],
        verdict: 'parked',
      })
    );

    expect(published.reason).toContain('no stopping finding is listed');
  });

  test('a park with no reason on a moved PR head still says its stopping findings are not listed', () => {
    const effects = fakeEffects({onRun: githubAt('c'.repeat(40))});
    const published = publishVerdict(
      contextFor(effects),
      summary({
        reason: '',
        stoppingFindings: [{id: 'review#1'} as Finding],
        verdict: 'parked',
      })
    );

    expect(published.reason).toContain('no stopping finding is listed');
  });

  test('a park whose PR head cannot be read keeps its stopping findings listed', () => {
    const answer = githubAt(HEAD);
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') && call.args.includes('headRefOid') ?
          fail()
        : answer(call),
    });
    const published = publishVerdict(
      contextFor(effects),
      summary({
        reason: 'the prose fix left 2 unfixed',
        stoppingFindings: [
          {
            file: 'a.ts',
            id: 'review#1',
            isSecurity: false,
            severity: 'Major',
            summary: 'a defect',
          } as Finding,
        ],
        verdict: 'parked',
      })
    );

    expect(published.reason).toBe(
      'the prose fix left 2 unfixed; the PR head could not be read'
    );
    expect(
      effects.files.get('/main/.gaia/local/protected/audit/stopping-12.json')
    ).toContain('review#1');
  });

  test('an empty park reason still parks with a detail the park script accepts', () => {
    const effects = fakeEffects({onRun: githubAt(HEAD)});

    publishVerdict(
      contextFor(effects),
      summary({reason: '', verdict: 'parked'})
    );

    expect(parkDetail(effects)).toBe('the audit parked without a reason');
  });

  test('an over-long park reason is cut to the park script limit', () => {
    const effects = fakeEffects({onRun: githubAt(HEAD)});

    publishVerdict(
      contextFor(effects),
      summary({reason: 'é'.repeat(3000), verdict: 'parked'})
    );

    const detail = parkDetail(effects) ?? '';

    expect(Buffer.byteLength(detail)).toBeLessThanOrEqual(2000);
    expect(detail.startsWith('éé')).toBe(true);
  });

  test('a failed gh pr ready after a clean status fails the publish with its cause', () => {
    const answer = githubAt(HEAD);
    const effects = fakeEffects({
      onRun: (call) => (isGh(call, 'pr', 'ready') ? fail('', 1) : answer(call)),
    });

    expect(() => publishVerdict(contextFor(effects), summary())).toThrow(
      'gh pr ready failed: exit 1'
    );
  });

  test.each(['clean', 'parked'] as const)(
    '%s: every GitHub call and the park run under a deadline',
    (verdict) => {
      const effects = fakeEffects({onRun: githubAt(HEAD)});

      publishVerdict(contextFor(effects), summary({reason: 'x', verdict}));

      const ghCalls = effects.runs.filter((run) => argvOf(run)[0] === 'gh');
      const parkCalls = effects.runs.filter((run) =>
        run.args.some((arg) => arg.endsWith('autonomy-park.sh'))
      );

      expect(ghCalls.length).toBeGreaterThanOrEqual(5);
      expect(parkCalls).toHaveLength(verdict === 'parked' ? 1 : 0);
      expect(
        [...ghCalls, ...parkCalls].every(
          (run) =>
            run.args[2] === 'bounded-run' ||
            (run.options?.timeoutSeconds ?? 0) > 0
        )
      ).toBe(true);
    }
  );

  test('interrupted: record and summary only, no status, cost or park', () => {
    const effects = fakeEffects({onRun: githubAt(HEAD)});

    publishVerdict(
      contextFor(effects),
      summary({reason: 'rate limit', verdict: 'interrupted'})
    );

    expect(
      effects.files.get(`/main/.gaia/local/protected/audit/record-${HEAD}.json`)
    ).toContain('"verdict": "interrupted"');
    expect(
      effects.runs.some((run) => run.args.includes('context=GAIA-Audit'))
    ).toBe(false);
    expect(effects.runs.some((run) => isGh(run, 'pr', 'edit'))).toBe(false);
  });
});
