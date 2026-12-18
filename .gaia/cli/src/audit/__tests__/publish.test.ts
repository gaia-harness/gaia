import {describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  BUILD_COST_END,
  BUILD_COST_START,
  replaceBuildCost,
  withBuildCost,
  withoutHeadStamp,
} from '../build-cost.js';
import {
  scrubForGitHub,
  SUMMARY_MARKER,
  UNCHECKED_TEXT_PLACEHOLDER,
} from '../comment.js';
import {priceCalls} from '../price-calls.js';
import {
  PARK_COMMENT_MARKER,
  upsertSummaryComment,
} from '../publish-comments.js';
import {statusDescription} from '../publish-status.js';
import {publishVerdict, writeRecord} from '../publish.js';
import {recordDirectory} from '../record.js';
import type {AuditRecord} from '../record.js';
import type {Finding} from '../state.js';
import type {RunCall} from './fake-effects.js';
import {argvOf, fail, fakeEffects, ok} from './fake-effects.js';
import {
  contextFor,
  DRIVER,
  FOLDER,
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

// `bash <machinery>/usage.sh pr ...`, run under a deadline.
const isUsage = (call: RunCall): boolean => {
  const argv = argvOf(call);

  return argv[0] === 'bash' && argv[2] === 'pr';
};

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

  test('a withheld text keeps its leading marker line, so the next publish finds its comment', () => {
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

describe('upsertSummaryComment', () => {
  type Comment = {body: string; id: number; user: {login: string}};

  const marked = (id: number, login: string): Comment => ({
    body: `${SUMMARY_MARKER}\nsummary`,
    id,
    user: {login},
  });
  const created = ['POST', 'repos/o/r/issues/12/comments'];
  const editedOwn = ['PATCH', 'repos/o/r/issues/comments/555'];

  test.each<[string, string | undefined, Comment[], string[]]>([
    [
      'only another author wrote one',
      'someone',
      [marked(111, 'mallory')],
      created,
    ],
    [
      'the other author login contains this one',
      'someone',
      [marked(111, 'someone-else')],
      created,
    ],
    [
      'another author wrote one listed before this account wrote its own',
      'someone',
      [marked(111, 'mallory'), marked(555, 'someone')],
      editedOwn,
    ],
    [
      'this account wrote two',
      'someone',
      [marked(555, 'someone'), marked(666, 'someone')],
      editedOwn,
    ],
    [
      'gh api user names no account',
      undefined,
      [marked(111, 'mallory'), marked(555, 'someone')],
      created,
    ],
  ])(
    'edits only a summary comment the `gh api user` account wrote: %s',
    (_title, login, comments, [method, target]) => {
      const effects = fakeEffects({
        onRun: (call) => {
          if (isGh(call, 'api', 'user')) {
            return login === undefined ? fail('HTTP 403') : ok(`${login}\n`);
          }

          const argv = argvOf(call);

          if (!argv.includes('--paginate')) return undefined;

          // The lookup's own filter runs over the PR's comments, as gh would.
          return ok(
            execFileSync('jq', ['-r', argv[argv.indexOf('--jq') + 1] ?? '.'], {
              encoding: 'utf8',
              input: JSON.stringify(comments),
            })
          );
        },
      });

      upsertSummaryComment(contextFor(effects), 'o/r', 'body');

      expect(
        effects.runs
          .filter((run) => run.args.includes('--method'))
          .map((run) => run.args)
      ).toEqual([
        [
          'api',
          '--method',
          method,
          target,
          '-F',
          `body=@${FOLDER}/pr-comment.md`,
        ],
      ]);
      expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toBe('body');
    }
  );

  test('edits the existing summary comment in place with PATCH', () => {
    const effects = fakeEffects({
      onRun: (call) => {
        if (isGh(call, 'api', 'user')) return ok('someone\n');

        return isGh(call, 'api') && call.args.includes('--paginate') ?
            ok('555\n666\n')
          : undefined;
      },
    });

    upsertSummaryComment(contextFor(effects), 'o/r', 'body');

    const write = effects.runs.at(-1);

    // Another account's comment under the marker is never picked.
    expect(
      effects.runs.find((run) => run.args.includes('--paginate'))?.args.at(-1)
    ).toContain('.user.login == "someone"');

    expect(write?.args).toEqual([
      'api',
      '--method',
      'PATCH',
      'repos/o/r/issues/comments/555',
      '-F',
      `body=@${FOLDER}/pr-comment.md`,
    ]);
    expect(effects.files.get(`${FOLDER}/pr-comment.md`)).toBe('body');
  });

  test('a failed lookup throws rather than posting a duplicate comment', () => {
    const effects = fakeEffects({
      onRun: (call) => {
        if (isGh(call, 'api', 'user')) return ok('someone\n');

        return isGh(call, 'api') && call.args.includes('--paginate') ?
            fail('offline')
          : undefined;
      },
    });

    expect(() =>
      upsertSummaryComment(contextFor(effects), 'o/r', 'body')
    ).toThrow('looking up the summary comment failed: offline');
    expect(effects.runs.some((run) => run.args.includes('POST'))).toBe(false);
  });

  test('creates the comment with POST on the first run', () => {
    const effects = fakeEffects();

    upsertSummaryComment(contextFor(effects), 'o/r', 'body');

    expect(effects.runs.at(-1)?.args.slice(0, 4)).toEqual([
      'api',
      '--method',
      'POST',
      'repos/o/r/issues/12/comments',
    ]);
    expect(effects.runs.at(-1)?.options?.timeoutSeconds).toBeGreaterThan(0);
  });
});

const isHeadBranchView = (call: {args: readonly string[]}): boolean =>
  call.args.includes('headRefName,isCrossRepository');

const prView = (body: string, call: {args: readonly string[]}) =>
  ok(isHeadBranchView(call) ? 'feat/head\n' : body);

test('replaceBuildCost excludes the audit children and writes the figure into the body block', () => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (isUsage(call)) {
        return {
          exitCode: 0,
          stderr: '! 1 session not yet flushed\n',
          stdout: 'At least 1.0M tokens, $2.00, 10m00s.\n',
        };
      }

      if (isGh(call, 'pr', 'view')) {
        return prView('Description.\n<!-- gaia-pr-body-head: abc -->\n', call);
      }

      return undefined;
    },
  });
  const call = {
    cliCostUsd: 0,
    exitCode: 0,
    kind: 'review',
    label: 'Review',
    model: 'opus',
    sessionId: 'child-a',
    step: 'review-1',
    usageByModel: {},
    wallSeconds: 1,
  };

  replaceBuildCost(contextFor(effects), [
    call,
    {...call, sessionId: ''},
    {...call, sessionId: 'child-b'},
  ]);

  expect(effects.files.get(`${FOLDER}/child-sessions.txt`)).toBe(
    'child-a\nchild-b\n'
  );
  expect(
    argvOf(effects.runs.find(isUsage) ?? {args: [], command: ''}).slice(2)
  ).toEqual([
    'pr',
    '12',
    '--exclude-sessions',
    `${FOLDER}/child-sessions.txt`,
    '--line',
  ]);
  expect(effects.files.get(`${FOLDER}/pr-body.md`)).toBe(
    `Description.\n\n${BUILD_COST_START}\n## Build cost\n\nAt least 1.0M tokens, $2.00, 10m00s. The audit's own cost is in its comment.\n${BUILD_COST_END}\n`
  );
  expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
    'not yet flushed'
  );
});

test('replaceBuildCost reads usage without the starting session id, so it never flushes a live session as finished', () => {
  const effects = fakeEffects({
    onRun: (call) =>
      isGh(call, 'pr', 'view') ? prView('Description.\n', call) : undefined,
  });
  const previous = process.env.CLAUDE_CODE_SESSION_ID;

  process.env.CLAUDE_CODE_SESSION_ID = 'main-session';

  try {
    replaceBuildCost(contextFor(effects), []);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
    else process.env.CLAUDE_CODE_SESSION_ID = previous;
  }

  const usage = effects.runs.find(isUsage);

  expect(usage?.options?.env).toBeDefined();
  expect(usage?.options?.env?.CLAUDE_CODE_SESSION_ID).toBeUndefined();
});

const buildCostBodyFor = (usage: {
  exitCode: number;
  stderr: string;
  stdout: string;
}): string => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (isUsage(call)) return usage;

      if (isGh(call, 'pr', 'view')) return prView('Description.\n', call);

      return undefined;
    },
  });

  replaceBuildCost(contextFor(effects), []);

  return effects.files.get(`${FOLDER}/pr-body.md`) ?? '';
};

const buildCostEventsFor = (usage: {
  exitCode: number;
  stderr: string;
  stdout: string;
}): string => {
  const effects = fakeEffects({
    onRun: (call) => (isUsage(call) ? usage : undefined),
  });

  replaceBuildCost(contextFor(effects), []);

  return effects.files.get(`${FOLDER}/events.jsonl`) ?? '';
};

// The readout answers nothing until it is handed the head branch.
const runHeadFallback = (options: {
  headBranch: string;
  headTotal?: number;
  headUsage: ReturnType<typeof ok>;
  headView?: ReturnType<typeof ok>;
}) => {
  const effects = fakeEffects({
    onRun: (call) => {
      if (isUsage(call)) {
        if (!argvOf(call).includes('--branch')) return ok();

        if (!argvOf(call).includes('--json')) return options.headUsage;

        return (
          options.headView ??
          ok(JSON.stringify({sum: {total: options.headTotal ?? 1_000_000}}))
        );
      }

      if (isGh(call, 'pr', 'view')) {
        return ok(
          isHeadBranchView(call) ? options.headBranch : 'Description.\n'
        );
      }

      return undefined;
    },
  });

  replaceBuildCost(contextFor(effects), []);

  return {
    body: effects.files.get(`${FOLDER}/pr-body.md`) ?? '',
    events: effects.files.get(`${FOLDER}/events.jsonl`) ?? '',
    headBranchView: effects.runs.find(isHeadBranchView),
    readouts: effects.runs.filter(isUsage),
  };
};

describe('replaceBuildCost when no edge or merge row resolves a branch', () => {
  test('reads the head branch', () => {
    const {body, readouts} = runHeadFallback({
      headBranch: 'feat/head\n',
      headUsage: ok('1.0M tokens, $2.00, 1m.\n'),
    });

    expect(
      argvOf(readouts.at(-1) ?? {args: [], command: ''}).slice(2, 6)
    ).toEqual(['pr', '12', '--branch', 'feat/head']);
    expect(body).toContain('1.0M tokens, $2.00, 1m.');
  });

  test('a head figure with no spend behind it is no record', () => {
    const {body} = runHeadFallback({
      headBranch: 'feat/head\n',
      headTotal: 0,
      headUsage: ok('0.0M tokens, $0.00, 0s.\n'),
    });

    expect(body).toContain('the usage ledger holds no record');
    expect(body).not.toContain('0.0M tokens');
  });

  test('a head figure whose spend check fails is kept and the failure logged', () => {
    const {body, events} = runHeadFallback({
      headBranch: 'feat/head\n',
      headUsage: ok('1.0M tokens, $2.00, 1m.\n'),
      headView: {exitCode: 124, stderr: 'timed out', stdout: ''},
    });

    expect(body).toContain('1.0M tokens, $2.00, 1m.');
    expect(events).toContain('build-cost-head-view-failed');
  });

  test('never reads the head branch of a fork', () => {
    const {body, headBranchView, readouts} = runHeadFallback({
      headBranch: '',
      headUsage: ok(),
    });

    expect(headBranchView?.args).toContain(
      'if .isCrossRepository then "" else .headRefName end'
    );
    expect(readouts).toHaveLength(1);
    expect(body).toContain('the usage ledger holds no record');
  });

  test('a failed head-branch lookup logs why and publishes no record instead of throwing', () => {
    const effects = fakeEffects({
      onRun: (call) => {
        if (isUsage(call)) return ok();

        if (isGh(call, 'pr', 'view')) {
          return isHeadBranchView(call) ?
              fail('rate limited')
            : ok('Description.\n');
        }

        return undefined;
      },
    });

    replaceBuildCost(contextFor(effects), []);

    expect(effects.files.get(`${FOLDER}/pr-body.md`)).toContain(
      'the usage ledger holds no record'
    );
    expect(effects.files.get(`${FOLDER}/events.jsonl`)).toContain(
      'rate limited'
    );
  });

  test('a head branch the readout refuses is no record, not a failed readout', () => {
    const {body} = runHeadFallback({
      headBranch: 'main\n',
      headUsage: {
        exitCode: 0,
        stderr: 'usage pr: --branch names no feature branch\n',
        stdout: '',
      },
    });

    expect(body).toContain('the usage ledger holds no record');
  });
});

describe('replaceBuildCost when usage prints no figure', () => {
  const bodyFor = buildCostBodyFor;

  test('a refused flag says the readout failed, not that the ledger is empty', () => {
    const body = bodyFor({
      exitCode: 0,
      stderr: 'usage pr: unknown flag --line\n',
      stdout: '',
    });

    expect(body).toContain('Unavailable: the usage readout failed');
    expect(body).not.toContain('holds no record');
  });

  test('the inactive line is not printed as the figure', () => {
    const body = bodyFor({
      exitCode: 0,
      stderr: '',
      stdout: 'usage tracking inactive: jq not found\n',
    });

    expect(body).toContain(
      'Unavailable: usage tracking is inactive on the auditing machine.'
    );
    expect(body).not.toContain('jq not found');
  });

  test('an empty readout with no error says the ledger holds no record', () => {
    expect(bodyFor({exitCode: 0, stderr: '', stdout: ''})).toContain(
      'Unavailable: the usage ledger holds no record for this pull request.'
    );
  });

  test('a cost box from a copy older than `pr --line` says the readout failed, never the box', () => {
    const body = bodyFor({
      exitCode: 0,
      stderr: '',
      stdout:
        'PR #7 Cost\n  Total 1.0M tokens\n  ! capture hooks not registered\n',
    });

    expect(body).toContain('Unavailable: the usage readout failed');
    expect(body).not.toContain('PR #7 Cost');
    expect(
      buildCostEventsFor({exitCode: 0, stderr: '', stdout: 'PR #7 Cost\n'})
    ).toContain('"kind":"build-cost-markers"');
  });

  test('a readout past its deadline says the readout failed, never a partial figure', () => {
    const body = bodyFor({
      exitCode: 124,
      stderr: '',
      stdout: 'At least 1.0M',
    });

    expect(body).toContain('Unavailable: the usage readout failed');
    expect(body).not.toContain('At least 1.0M');
  });

  test('a readout that prints a sentence and then exits non-zero says the readout failed, never the sentence', () => {
    const body = bodyFor({
      exitCode: 1,
      stderr: '',
      stdout: 'This pull request cost 1.0M tokens.\n',
    });

    expect(body).toContain('Unavailable: the usage readout failed');
    expect(body).not.toContain('This pull request cost 1.0M tokens.');
  });
});

describe('replaceBuildCost logs a failed readout the body points at', () => {
  test('a non-zero exit with no stderr still logs the exit code', () => {
    const events = buildCostEventsFor({exitCode: 1, stderr: '', stdout: ''});

    expect(events).toContain('"kind":"build-cost-markers"');
    expect(events).toContain('"exit_code":1');
  });

  test('the usage error line survives a marker tail longer than the log keeps', () => {
    const events = buildCostEventsFor({
      exitCode: 0,
      stderr: `usage pr: unknown flag --line\n${'  ! a marker line\n'.repeat(200)}`,
      stdout: '',
    });

    expect(events).toContain('"error":"usage pr: unknown flag --line"');
  });
});

test('replaceBuildCost runs usage and both gh calls under a deadline', () => {
  const effects = fakeEffects({
    onRun: (call) =>
      isGh(call, 'pr', 'view') ? prView('Description.\n', call) : undefined,
  });

  replaceBuildCost(contextFor(effects), []);

  const bounded = effects.runs
    .filter((run) => run.args[2] === 'bounded-run')
    .map((run) => argvOf(run).slice(0, 3));

  expect(bounded).toEqual([
    ['bash', '/machinery/.gaia/scripts/usage.sh', 'pr'],
    ['gh', 'pr', 'view'],
    ['bash', '/machinery/.gaia/scripts/usage.sh', 'pr'],
    ['bash', '/machinery/.gaia/scripts/machine-local-ref-lib.sh', 'text'],
    ['gh', 'pr', 'view'],
    ['gh', 'pr', 'edit'],
  ]);
  expect(effects.runs.filter((run) => run.command === 'gh')).toEqual([]);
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

const githubAt = (prHead: string) => (call: RunCall) => {
  if (isGh(call, 'repo', 'view')) return ok('o/r\n');

  if (isGh(call, 'pr', 'view') && call.args.includes('headRefOid')) {
    return ok(`${prHead}\n`);
  }

  return undefined;
};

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

  test('the record carries the run cost the comment prices', () => {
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
    // The comment opens its sentence with the reason, capitalized.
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

  test('interrupted: record and comment only, no status, cost or park', () => {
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

describe('withoutHeadStamp', () => {
  test('drops every head stamp line and keeps the rest of the body', () => {
    expect(
      withoutHeadStamp(
        'Summary.\n<!-- gaia-pr-body-head: abc -->\nMore.\n  <!-- gaia-pr-body-head: def -->\n'
      )
    ).toBe('Summary.\nMore.');
  });

  test('drops a stamp the shell lib counts in a CRLF body with other leading whitespace', () => {
    expect(
      withoutHeadStamp(
        'Summary.\r\n\n\v<!--\fgaia-pr-body-head: abc -->\r\nMore.\r\n'
      )
    ).toBe('Summary.\r\n\nMore.');
  });

  test('keeps a line led by a Unicode space the shell lib does not count as a stamp', () => {
    expect(withoutHeadStamp('Summary.\n <!-- gaia-pr-body-head: abc -->')).toBe(
      'Summary.\n <!-- gaia-pr-body-head: abc -->'
    );
  });

  test('a body with no stamp is unchanged', () => {
    expect(withoutHeadStamp('Summary.\n\nMore.')).toBe('Summary.\n\nMore.');
  });
});

describe('priceCalls', () => {
  const call = {
    cliCostUsd: 3,
    exitCode: 0,
    kind: 'review',
    label: 'Review',
    model: 'opus',
    sessionId: 's',
    step: 'review-1',
    usageByModel: {
      'claude-haiku-4-5': {
        cache_read: 0,
        cache_write_1h: 0,
        cache_write_5m: 0,
        fresh_input: 900,
        output: 0,
      },
      'claude-opus-5-5': {
        cache_read: 0,
        cache_write_1h: 0,
        cache_write_5m: 0,
        fresh_input: 100,
        output: 0,
      },
    },
    wallSeconds: 1,
  };

  test('each model is priced on its own row and the costliest names the call', () => {
    const effects = fakeEffects({onRun: () => ok('[0.1,2.5]\n')});

    expect(priceCalls(contextFor(effects), [call], '2026-12-08')).toEqual([
      {costUsd: 2.6, model: 'claude-opus-5-5'},
    ]);
  });

  test('pricing runs under a deadline, so a stall cannot hang publish', () => {
    const effects = fakeEffects({onRun: () => ok('[0.1,2.5]\n')});

    priceCalls(contextFor(effects), [call], '2026-12-08');

    expect(effects.runs.map((run) => run.args[2])).toEqual(['bounded-run']);
    expect(Number(effects.runs[0]?.args[3])).toBeGreaterThan(0);
  });

  test('when pricing fails the CLI figure stands and the most tokens name the model', () => {
    const effects = fakeEffects({onRun: () => fail('no rates')});

    expect(priceCalls(contextFor(effects), [call], '2026-12-08')).toEqual([
      {costUsd: 3, model: 'claude-haiku-4-5'},
    ]);
  });
});
