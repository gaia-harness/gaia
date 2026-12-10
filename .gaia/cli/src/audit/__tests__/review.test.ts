import {expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import type {CallResult, CallSpec} from '../model.js';
import {AuditStop} from '../model.js';
import {runPrReview} from '../pr-review.js';
import {publishVerdict} from '../publish.js';
import {standingFindings} from '../review-scope.js';
import {addFindings, runReview} from '../review.js';
import {firstReviewRange} from '../scoped-review.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {TierPlan} from '../tier.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {contextFor, FOLDER, HEAD, isGh, summary} from './publish-world.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const MACHINERY = '/machinery';
const BRIEF = '/main/.gaia/local/runs/feat/x/audit/t/brief.md';
const CHECKLISTS = '.gaia/audit/checklists';
const checklistNames = readdirSync(path.join(REPOSITORY_ROOT, CHECKLISTS));

/** The shipped prompts and checklists, served from the fake machinery copy. */
const withMachinery = (effects: FakeEffects): FakeEffects => {
  for (const name of ['review', 'review-brief']) {
    const relative = `.gaia/audit/prompts/${name}.md`;

    effects.files.set(
      `${MACHINERY}/${relative}`,
      readFileSync(path.join(REPOSITORY_ROOT, relative), 'utf8')
    );
  }

  for (const name of checklistNames) {
    effects.files.set(
      `${MACHINERY}/${CHECKLISTS}/${name}`,
      readFileSync(path.join(REPOSITORY_ROOT, CHECKLISTS, name), 'utf8')
    );
  }

  return effects;
};

/** A checklist's lead sentence, the first line of its body. */
const leadOf = (name: string): string => {
  const text = readFileSync(
    path.join(REPOSITORY_ROOT, CHECKLISTS, `${name}.md`),
    'utf8'
  );

  return text.split('---\n', 3)[2]?.split('\n', 1)[0] ?? '';
};

const answering =
  (changedPaths: readonly string[]) =>
  (call: RunCall): ProcessResult | undefined => {
    if (call.command === 'ls') return ok(`${checklistNames.join('\n')}\n`);
    if (call.command === 'git') return ok(`${changedPaths.join('\n')}\n`);

    return undefined;
  };

const callResult = (overrides: Partial<CallResult>): CallResult => ({
  isOk: true,
  isRateLimited: false,
  record: {
    cliCostUsd: 0,
    exitCode: 0,
    kind: 'review',
    label: 'Test',
    model: 'opus',
    sessionId: 'r',
    step: 'review-1',
    usageByModel: {},
    wallSeconds: 1,
  },
  result: '',
  structured: undefined,
  ...overrides,
});

const reviewAnswer = (findings: unknown[]): CallResult =>
  callResult({
    result: `Found these.\n\n\`\`\`json\n${JSON.stringify(findings)}\n\`\`\`\n`,
  });

type Setup = {
  changedPaths?: string[];
  hasRequirements?: boolean;
  isMaintainerRepo?: boolean;
  results?: CallResult[];
};

const setup = ({
  changedPaths = ['apps/web/app/root.tsx'],
  hasRequirements = true,
  isMaintainerRepo = false,
  results = [reviewAnswer([])],
}: Setup = {}) => {
  const effects = withMachinery(fakeEffects({onRun: answering(changedPaths)}));
  const specs: Omit<CallSpec, 'deadlineSeconds'>[] = [];
  const context: FlowContext = {
    auditFolder: '/main/.gaia/local/runs/feat/x/audit/t',
    base: 'base-sha',
    briefFile: BRIEF,
    call: async (spec) => {
      specs.push(spec);
      const next = results.shift();

      return next === undefined ?
          Promise.reject(new Error('unexpected call'))
        : Promise.resolve(next);
    },
    effects,
    hasRequirements,
    isMaintainerRepo,
    isUnattendedAutonomy: false,
    machineryRoot: MACHINERY,
    mainRoot: '/main',
    pr: 12,
    preAuditHead: 'head-sha',
    root: '/tree',
    runFolder: '/main/.gaia/local/runs/feat/x',
    state: emptyAuditState(),
  };

  return {context, effects, specs};
};

const promptFor = async (options: Setup): Promise<string> => {
  const {context, specs} = setup(options);

  await runReview(
    context,
    {label: 'Review', step: 'review-1'},
    'base-sha...HEAD'
  );

  return specs[0]?.prompt ?? '';
};

test('the review is one read-only Opus call over the range with the brief and severity sentences', async () => {
  const {context, effects, specs} = setup();

  await runReview(
    context,
    {label: 'Review', step: 'review-1'},
    'base-sha...HEAD'
  );

  expect(specs).toHaveLength(1);
  expect(specs[0]).toMatchObject({
    kind: 'review',
    model: 'opus',
    shape: 'readOnly',
    step: 'review-1',
  });

  const prompt = specs[0]?.prompt ?? '';

  expect(
    prompt.startsWith('/code-review high --max-findings all base-sha...HEAD\n')
  ).toBe(true);
  expect(prompt).toContain(`requirements in ${BRIEF}`);
  expect(prompt).toContain('"severity"');
  expect(prompt).toContain('"security": true');
  expect(prompt).not.toContain('{{');
  expect(effects.runs).toContainEqual({
    args: [
      '-C',
      '/tree',
      'diff',
      '--name-only',
      '--no-renames',
      'base-sha...HEAD',
    ],
    command: 'git',
    options: undefined,
  });
});

test('no recorded requirement leaves the brief sentence out', async () => {
  const prompt = await promptFor({hasRequirements: false});

  expect(prompt).not.toContain(BRIEF);
  expect(prompt).toContain('"severity"');
});

test('a web-only change appends no checklist', async () => {
  const prompt = await promptFor({});

  for (const name of ['shell', 'github-workflows']) {
    expect(prompt).not.toContain(leadOf(name));
  }
});

test('a shell change appends the shell checklist only', async () => {
  const prompt = await promptFor({changedPaths: ['scripts/deploy.sh']});

  expect(prompt).toContain(leadOf('shell'));
  expect(prompt).not.toContain(leadOf('github-workflows'));
  expect(prompt).toContain('1. An unquoted');
});

test('a workflow change appends the workflows checklist only', async () => {
  const prompt = await promptFor({
    changedPaths: ['.github/workflows/ci.yml'],
  });

  expect(prompt).toContain(leadOf('github-workflows'));
  expect(prompt).not.toContain(leadOf('shell'));
});

test('framework shell in the maintainer repo appends the shell checklist once, ahead of the maintainer shell one', async () => {
  const prompt = await promptFor({
    changedPaths: [
      '.gaia/scripts/audit-light-route.sh',
      '.gaia/release-exclude',
    ],
    isMaintainerRepo: true,
  });
  const shell = prompt.indexOf(leadOf('shell'));
  const maintainerShell = prompt.indexOf(leadOf('maintainer-shell'));

  expect(shell).toBeGreaterThan(-1);
  expect(maintainerShell).toBeGreaterThan(shell);
  expect(prompt.split(leadOf('shell'))).toHaveLength(2);
  expect(prompt).not.toContain(leadOf('maintainer-node'));
});

test('maintainer checklists are skipped outside the maintainer repo', async () => {
  const prompt = await promptFor({
    changedPaths: [
      '.gaia/scripts/audit-light-route.sh',
      '.gaia/cli/src/index.ts',
    ],
  });

  expect(prompt).toContain(leadOf('shell'));
  expect(prompt).not.toContain(leadOf('maintainer-shell'));
  expect(prompt).not.toContain(leadOf('maintainer-node'));
});

test('findings are added open with an unknown severity as Major, a default category and the security flag', async () => {
  const {context} = setup({
    results: [
      reviewAnswer([
        {
          category: 'security',
          failure_scenario: 'a forged request reads it',
          file: 'apps/web/app/a.ts',
          line: 4,
          security: true,
          severity: 'critical',
          summary: 'leak',
        },
        {file: 'b.ts', line: 'x', severity: 'Blocker', summary: 'odd'},
        {file: 'c.ts', security: 'yes', severity: 'Minor', summary: 'small'},
        'not a finding',
      ]),
    ],
  });

  const findings = await runReview(
    context,
    {label: 'Review', step: 'review-1'},
    'base-sha...HEAD'
  );

  expect(findings).toEqual([
    {
      category: 'security',
      failureScenario: 'a forged request reads it',
      file: 'apps/web/app/a.ts',
      id: 'review-1#1',
      isSecurity: true,
      line: 4,
      notes: [],
      outcome: 'open',
      severity: 'Critical',
      source: 'review-1',
      summary: 'leak',
    },
    {
      category: 'defect',
      failureScenario: '',
      file: 'b.ts',
      id: 'review-1#2',
      isSecurity: false,
      line: undefined,
      notes: [],
      outcome: 'open',
      severity: 'Major',
      source: 'review-1',
      summary: 'odd',
    },
    expect.objectContaining({
      id: 'review-1#3',
      isSecurity: false,
      severity: 'Minor',
    }),
  ]);
  expect(context.state.findings).toEqual(findings);
});

test('a scoped review marks a finding in a file a handed security finding names as security, whatever the model echoes', async () => {
  const {context, effects} = setup({
    results: [
      reviewAnswer([
        {file: 'src/a.ts', severity: 'Major', summary: 'reported again'},
        {file: 'src/b.ts', severity: 'Minor', summary: 'unrelated'},
      ]),
    ],
  });

  effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/review-delta.md`,
    '{{CONTEXT_FILE}} {{PRIOR_FINDINGS_FILE}}\n'
  );
  context.state.findings = addFindings(context, 'review', [
    {file: 'src/a.ts', security: true, severity: 'Major', summary: 'secret'},
  ]);
  context.state.findings[0]!.outcome = 'fixed';

  const findings = await runReview(
    context,
    {
      label: 'Fix review',
      scope: {contextFile: '/c.diff', priorFindingsFile: '/p.json'},
      step: 'fix-review-1',
    },
    'before...after'
  );

  expect(findings.map(({file, isSecurity}) => [file, isSecurity])).toEqual([
    ['src/a.ts', true],
    ['src/b.ts', false],
  ]);
  // Marked by its file alone, so the next run still re-checks it, unpublished.
  expect(standingFindings(findings)).toEqual([
    {
      file: 'src/a.ts',
      severity: 'Major',
      summary: 'reported again',
      unpublished: true,
    },
    {file: 'src/b.ts', severity: 'Minor', summary: 'unrelated'},
  ]);
});

test('a finding marked security only by its file is never published, including when a later run re-checks it', async () => {
  const byFile = 'an expired token is accepted at the callback';
  const plain = 'the list renders its rows twice';
  const earlier = setup({
    results: [
      reviewAnswer([
        {file: 'src/a.ts', severity: 'Major', summary: byFile},
        {file: 'src/b.ts', severity: 'Minor', summary: plain},
      ]),
    ],
  });

  earlier.effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/review-delta.md`,
    '{{CONTEXT_FILE}} {{PRIOR_FINDINGS_FILE}}\n'
  );
  earlier.context.state.findings = addFindings(earlier.context, 'review', [
    {file: 'src/a.ts', security: true, severity: 'Major', summary: 'secret'},
  ]);
  earlier.context.state.findings[0]!.outcome = 'fixed';

  const findings = await runReview(
    earlier.context,
    {
      label: 'Fix review',
      scope: {contextFile: '/c.diff', priorFindingsFile: '/p.json'},
      step: 'fix-review-1',
    },
    'before...after'
  );

  expect(findings.map(({file, isSecurity}) => [file, isSecurity])).toEqual([
    ['src/a.ts', true],
    ['src/b.ts', false],
  ]);

  // Marked by its file alone, so the next run still re-checks it, unpublished.
  const carried = standingFindings(findings);

  expect(carried).toEqual([
    {file: 'src/a.ts', severity: 'Major', summary: byFile, unpublished: true},
    {file: 'src/b.ts', severity: 'Minor', summary: plain},
  ]);

  // The later run: each of its reviewers reports again whatever it was handed,
  // with no security mark of its own.
  const {context, effects} = setup();
  const temporary = '/scratch/pr-review';
  const answer = effects.run.bind(effects);

  context.effects = {
    ...effects,
    run: (command, args, options) =>
      command === 'mktemp' ?
        ok(`${temporary}\n`)
      : answer(command, args, options),
  };

  for (const name of ['review-delta', 'pr-review']) {
    effects.files.set(
      `${MACHINERY}/.gaia/audit/prompts/${name}.md`,
      `${name}\n`
    );
  }

  context.state.tier = {
    ancestor: 'a'.repeat(40),
    isPrReviewed: true,
    isSpecialistSeed: true,
    paths: ['src/a.ts', 'src/b.ts'],
    priorFindings: carried,
    reason: 'changes since aaaaaaaaa',
    tier: 'delta',
  };

  const {range, scope} = firstReviewRange(context);
  const handedTo = (label: string): string =>
    effects.files.get(`${context.auditFolder}/${label}-prior-findings.json`) ??
    '[]';

  context.call = async (spec) => {
    if (spec.kind !== 'pr-review') {
      return callResult({result: handedTo('review')});
    }

    effects.files.set(`${temporary}/pr-review.json`, handedTo('pr-review'));

    return callResult({});
  };

  await runReview(context, {label: 'Review', scope, step: 'review'}, range);
  await runPrReview(context);

  // The later run did re-check it.
  expect(context.state.findings.map(({summary: text}) => text)).toContain(
    byFile
  );

  // The PR review was handed the earlier findings too, not an empty list.
  expect(
    context.state.findings
      .filter(({source}) => source === 'pr-review')
      .map(({summary: text}) => text)
  ).toContain(plain);

  const published = fakeEffects({
    onRun: (call) => {
      if (isGh(call, 'repo')) return ok('owner/repository\n');

      return isGh(call, 'pr', 'view') ? ok(`${HEAD}\n`) : undefined;
    },
  });

  publishVerdict(
    contextFor(published),
    summary({
      findings: context.state.findings,
      isReviewed: true,
      reason: 'findings still stand',
      verdict: 'parked',
    })
  );

  const comment = published.files.get(`${FOLDER}/pr-comment.md`);

  expect(comment).toContain(plain);
  expect(comment).not.toContain(byFile);
  expect(JSON.stringify(published.runs.map((run) => run.args))).not.toContain(
    byFile
  );

  // The run after that is told the same.
  expect(
    standingFindings(context.state.findings).filter(
      (finding) => finding.summary === byFile && finding.unpublished !== true
    )
  ).toEqual([]);
});

test('a whole-branch review and the PR review keep a carried unpublished file unpublished', async () => {
  const reported = reviewAnswer([
    {file: 'src/a.ts', severity: 'Major', summary: 'reported again'},
  ]);
  const {context, effects} = setup();
  const temporary = '/scratch/pr-review';
  const answer = effects.run.bind(effects);

  context.effects = {
    ...effects,
    run: (command, args, options) =>
      command === 'mktemp' ?
        ok(`${temporary}\n`)
      : answer(command, args, options),
  };

  effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/pr-review.md`,
    'pr-review\n'
  );
  context.state.tier = {
    reason: 'the run on aaaaaaaaa parked on a security finding',
    tier: 'full',
    unpublishedFiles: ['src/a.ts'],
  };

  context.call = async (spec) => {
    if (spec.kind !== 'pr-review') return reported;

    effects.files.set(
      `${temporary}/pr-review.json`,
      JSON.stringify([{file: 'src/a.ts', summary: 'seen by the PR review'}])
    );

    return callResult({});
  };

  await runReview(context, {label: 'Review', step: 'review'}, 'base...HEAD');
  await runPrReview(context);

  expect(
    context.state.findings.map(({isSecurity, source}) => [source, isSecurity])
  ).toEqual([
    ['review', true],
    ['pr-review', true],
  ]);
});

const carriedPlan: TierPlan = {
  reason: 'the run on aaaaaaaaa parked on a security finding',
  tier: 'full',
  unpublishedFiles: ['src/a.ts'],
};

const deltaPlan: TierPlan = {
  ancestor: 'a'.repeat(40),
  isPrReviewed: true,
  isSpecialistSeed: true,
  paths: ['src/a.ts', 'src/b.ts'],
  priorFindings: [
    {
      file: 'src/a.ts',
      severity: 'Major',
      summary: 'an earlier finding kept local',
      unpublished: true,
    },
  ],
  reason: 'changes since aaaaaaaaa',
  tier: 'delta',
};

const reviewFirstRange = async (context: FlowContext): Promise<unknown> => {
  const {range, scope} = firstReviewRange(context);

  return runReview(context, {label: 'Review', scope, step: 'review'}, range);
};

test.each([
  {plan: deltaPlan, review: reviewFirstRange, reviewer: 'delta review'},
  {
    plan: carriedPlan,
    review: reviewFirstRange,
    reviewer: 'whole-branch review',
  },
  {plan: carriedPlan, review: runPrReview, reviewer: 'PR review'},
  {plan: deltaPlan, review: runPrReview, reviewer: 'PR review'},
])(
  'a finding in a file an earlier run kept unpublished is never published: $reviewer on a $plan.tier plan',
  async ({plan, review}) => {
    const kept = 'an expired token is accepted at the callback';
    const plain = 'the list renders its rows twice';
    const reported = [
      {file: 'src/a.ts', severity: 'Major', summary: kept},
      {file: 'src/b.ts', severity: 'Minor', summary: plain},
    ];
    const {context, effects} = setup();
    const temporary = '/scratch/pr-review';
    const answer = effects.run.bind(effects);

    context.effects = {
      ...effects,
      run: (command, args, options) =>
        command === 'mktemp' ?
          ok(`${temporary}\n`)
        : answer(command, args, options),
    };

    for (const name of ['review-delta', 'pr-review']) {
      effects.files.set(
        `${MACHINERY}/.gaia/audit/prompts/${name}.md`,
        `${name}\n`
      );
    }

    context.state.tier = plan;

    context.call = async (spec) => {
      if (spec.kind !== 'pr-review') return reviewAnswer(reported);

      effects.files.set(
        `${temporary}/pr-review.json`,
        JSON.stringify(reported)
      );

      return callResult({});
    };

    await review(context);

    // The review did report it.
    expect(context.state.findings.map(({summary: text}) => text)).toContain(
      kept
    );

    const published = fakeEffects({
      onRun: (call) => {
        if (isGh(call, 'repo')) return ok('owner/repository\n');

        return isGh(call, 'pr', 'view') ? ok(`${HEAD}\n`) : undefined;
      },
    });

    publishVerdict(
      contextFor(published),
      summary({
        findings: context.state.findings,
        isReviewed: true,
        reason: 'findings still stand',
        verdict: 'parked',
      })
    );

    const comment = published.files.get(`${FOLDER}/pr-comment.md`);

    expect(comment).toContain(plain);
    expect(comment).not.toContain(kept);
    expect(JSON.stringify(published.runs)).not.toContain(kept);
  }
);

test('addFindings numbers on from the findings a source already has', () => {
  const {context} = setup();

  addFindings(context, 'fix-review-1', [{summary: 'a'}]);
  addFindings(context, 'pr-review', [{summary: 'b'}]);

  expect(
    addFindings(context, 'fix-review-1', [{summary: 'c'}]).map(({id}) => id)
  ).toEqual(['fix-review-1#2']);
});

// The fix verifier's own path check: the paths it refuses, one per line, or
// nothing when it accepts every one.
const verifierRefusals = (paths: readonly string[]): string =>
  execFileSync(
    'bash',
    [
      '-c',
      'ERRORS_FILE=/dev/null; . "$1"; validate_paths dispositions 2>&1',
      'validate-paths',
      path.join(REPOSITORY_ROOT, '.gaia/scripts/audit-fix-verify-check-lib.sh'),
    ],
    {encoding: 'utf8', input: `${paths.join('\n')}\n`, timeout: 10_000}
  );

test('addFindings makes a path under the worktree or the main checkout repo-relative, which the fix verifier accepts', () => {
  const {context} = setup();
  const worktree = '/main/.claude/worktrees/x';

  context.root = worktree;

  const files = addFindings(context, 'review-1', [
    {file: `${worktree}/.gaia/scripts/a.sh`, summary: 'a'},
    {file: '/main/.claude/hooks/b.sh', summary: 'b'},
    {file: 'src/c.ts', summary: 'c'},
  ]).map(({file}) => file);

  expect(files).toEqual([
    '.gaia/scripts/a.sh',
    '.claude/hooks/b.sh',
    'src/c.ts',
  ]);
  expect(verifierRefusals(files)).toBe('');

  // A root given with a trailing slash still strips ahead of the main checkout.
  context.root = `${worktree}/`;

  expect(
    addFindings(context, 'review-2', [{file: `${worktree}/src/d.ts`}]).map(
      ({file}) => file
    )
  ).toEqual(['src/d.ts']);
  expect(verifierRefusals(['/main/.claude/hooks/b.sh'])).toContain('bad-input');
});

test('an unreadable answer is retried once, and the retry is read', async () => {
  const {context, specs} = setup({
    results: [
      callResult({result: 'no list here'}),
      callResult({
        result: '[{"file": "a.ts", "severity": "Minor", "summary": "s"}]',
      }),
    ],
  });

  const findings = await runReview(
    context,
    {label: 'Review', step: 'review-1'},
    'base-sha...HEAD'
  );

  expect(specs.map(({step}) => step)).toEqual(['review-1', 'review-1-retry']);
  expect(specs[1]?.prompt).toBe(specs[0]?.prompt);
  expect(findings.map(({id}) => id)).toEqual(['review-1#1']);
});

test('a failed call is retried even when its text holds an array', async () => {
  const {context, specs} = setup({
    results: [callResult({isOk: false, result: '[]'}), reviewAnswer([])],
  });

  await runReview(
    context,
    {label: 'Review', step: 'review-1'},
    'base-sha...HEAD'
  );

  expect(specs).toHaveLength(2);
});

test('two unreadable answers park the audit', async () => {
  const {context} = setup({
    results: [callResult({result: 'nothing'}), callResult({result: '[oops'})],
  });

  const stop = await runReview(
    context,
    {label: 'Review', step: 'review-1'},
    'base-sha...HEAD'
  ).catch((error: unknown) => error);

  expect(stop).toBeInstanceOf(AuditStop);
  expect(stop).toMatchObject({
    message: 'review-1: the review returned no findings list twice',
    verdict: 'parked',
  });
});

test('a rate-limited call interrupts the audit without a retry', async () => {
  const {context, specs} = setup({
    results: [callResult({isOk: false, isRateLimited: true})],
  });

  const stop = await runReview(
    context,
    {label: 'Review', step: 'review-1'},
    'base-sha...HEAD'
  ).catch((error: unknown) => error);

  expect(stop).toMatchObject({
    message: 'review-1 hit a rate limit',
    verdict: 'interrupted',
  });
  expect(specs).toHaveLength(1);
});

test('changed paths that cannot be read park the audit before any call', async () => {
  const {context, effects, specs} = setup();

  effects.run = (command) => (command === 'git' ? fail() : ok());

  const stop = await runReview(
    context,
    {label: 'Review', step: 'review-1'},
    'base-sha...HEAD'
  ).catch((error: unknown) => error);

  expect(stop).toMatchObject({verdict: 'parked'});
  expect(specs).toHaveLength(0);
});
