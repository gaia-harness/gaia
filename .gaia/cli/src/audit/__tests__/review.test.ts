import {expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import type {ProcessResult} from '../../util/run-process.js';
import {AuditStop} from '../audit-stop.js';
import {settleLeftovers} from '../leftover-settle.js';
import type {CallResult, CallSpec} from '../model.js';
import type {RecordFinding} from '../record.js';
import {addFindings} from '../review.js';
import {runReview} from '../run-review.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const MACHINERY = '/machinery';
const BRIEF = '/main/.gaia/local/runs/feat/x/audit/t/brief.md';
const CHECKLISTS = '.gaia/audit/checklists';
const checklistNames = readdirSync(path.join(REPOSITORY_ROOT, CHECKLISTS));

/** The shipped prompts and checklists, served from the fake machinery copy. */
const withMachinery = (effects: FakeEffects): FakeEffects => {
  for (const name of [
    'minor-limits',
    'note',
    'record-only',
    'review',
    'review-brief',
    'review-own-fix',
    'wording-repair',
  ]) {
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
    branch: 'feat/x',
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
    temporaryRoot: '/tmp-root',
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
  expect(prompt).toContain('How to repair a false');
  expect(prompt).toContain('the "severity" "Note"');
  expect(prompt).toContain('"unnoticed_because"');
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
      isFlaggedSecurity: true,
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
      isFlaggedSecurity: false,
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

test('addFindings numbers on from the findings a source already has', () => {
  const {context} = setup();

  addFindings(context, 'fix-review-1', [{summary: 'a'}]);
  addFindings(context, 'pr-review', [{summary: 'b'}]);

  expect(
    addFindings(context, 'fix-review-1', [{summary: 'c'}]).map(({id}) => id)
  ).toEqual(['fix-review-1#2']);
});

test.each(['recorded', 'polish', 'refuted'] as const)(
  'a re-report raising a %s finding to Critical reopens it',
  (outcome) => {
    const {context} = setup();
    const [held] = addFindings(context, 'review', [
      {file: 'src/a.ts', severity: 'Minor', summary: 'a'},
    ]);
    held!.outcome = outcome;

    addFindings(context, 'fix-review-1', [
      {file: 'src/a.ts', id: held!.id, severity: 'Critical', summary: 'a'},
    ]);

    expect(held).toMatchObject({outcome: 'open', severity: 'Critical'});
  }
);

test.each<[string, Partial<Finding>]>([
  ['a PR body finding', {file: 'PR body', outcome: 'recorded'}],
  ['a protected finding', {outcome: 'protected'}],
  [
    'a finding the requirements contradict',
    {outcome: 'disputed', refutation: {by: 'Requirements', reason: 'r'}},
  ],
  [
    'a finding the judge refuted',
    {outcome: 'refuted', refutation: {by: 'Judge', reason: 'r'}},
  ],
])('a re-report raising %s does not reopen it', (_kind, settled) => {
  const {context} = setup();
  const [held] = addFindings(context, 'review', [
    {file: settled.file ?? 'src/a.ts', severity: 'Minor', summary: 'a'},
  ]);
  Object.assign(held!, settled);

  addFindings(context, 'fix-review-1', [
    {file: held!.file, id: held!.id, severity: 'Critical', summary: 'a'},
  ]);

  expect(held).toMatchObject({...settled, severity: 'Critical'});
});

test('a re-report raising a deferred Minor to Major reopens it and drops its deferral', () => {
  const {context} = setup();
  const [held] = addFindings(context, 'review', [
    {file: 'src/a.ts', severity: 'Minor', summary: 'a'},
  ]);
  Object.assign(held!, {
    deferral: {by: 'driver', criterion: 5, reason: 'r'},
    outcome: 'deferred',
  });

  addFindings(context, 'final-gate-fix-review', [
    {file: 'src/a.ts', id: held!.id, severity: 'Major', summary: 'a'},
  ]);

  expect(held).toMatchObject({outcome: 'open', severity: 'Major'});
  expect(held).not.toHaveProperty('deferral');
});

test('a reopened finding drops its earlier question and challenge', () => {
  const {context} = setup();
  const [held] = addFindings(context, 'review', [
    {file: 'src/a.ts', severity: 'Minor', summary: 'a'},
  ]);
  Object.assign(held!, {
    challenger: 'stands',
    challengerText: 'STANDS',
    outcome: 'recorded',
    question: 'does it apply?',
  });

  addFindings(context, 'fix-review-1', [
    {file: 'src/a.ts', id: held!.id, severity: 'Major', summary: 'a'},
  ]);

  expect(held).toMatchObject({outcome: 'open'});
  expect(held).not.toHaveProperty('question');
  expect(held).not.toHaveProperty('challenger');
  expect(held).not.toHaveProperty('challengerText');
});

test("the review reads the threat model page at the driver's copy, never by a git command of its own", async () => {
  const {context, specs} = setup();

  await runReview(
    context,
    {label: 'Review', step: 'review'},
    'base-sha...HEAD'
  );

  const prompt = specs[0]?.prompt ?? '';

  expect(prompt).toContain(
    `${MACHINERY}/wiki/concepts/Machinery Threat Model.md`
  );
  expect(prompt).not.toMatch(/`git (show|merge-base)/);
});

test('the review prompt names the stated design choices file, and an empty path when the context has none', async () => {
  const stated = setup();

  stated.context.designChoicesFile = '/audit/design-choices.md';
  await runReview(stated.context, {label: 'Review', step: 'review'}, 'a...b');

  expect(stated.specs[0]?.prompt).toContain(
    'Stated design choices: /audit/design-choices.md ('
  );

  const none = setup();

  await runReview(none.context, {label: 'Review', step: 'review'}, 'a...b');
  expect(none.specs[0]?.prompt).toContain('Stated design choices:  (no path');
});

test('a whole-range scope takes the re-check without the delta instruction', async () => {
  const {context, effects, specs} = setup();

  effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/review-delta.md`,
    readFileSync(
      path.join(REPOSITORY_ROOT, '.gaia/audit/prompts/review-delta.md'),
      'utf8'
    )
  );

  await runReview(
    context,
    {
      label: 'Fix review',
      scope: {
        contextFile: '/f/context.diff',
        isWholeRange: true,
        priorFindingsFile: '/f/prior.json',
      },
      step: 'fix-review-1',
    },
    'base-sha...HEAD'
  );

  expect(specs[0]?.prompt).toContain('/f/prior.json');
  expect(specs[0]?.prompt).not.toContain('/f/context.diff');
  expect(specs[0]?.prompt).not.toContain('Read each changed hunk');
});

test('the re-check of a whole-range scope does not depend on the paragraph layout', async () => {
  const {context, effects, specs} = setup();
  const shipped = readFileSync(
    path.join(REPOSITORY_ROOT, '.gaia/audit/prompts/review-delta.md'),
    'utf8'
  );

  effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/review-delta.md`,
    shipped.replaceAll(/\n{2,}/g, '\n')
  );

  await runReview(
    context,
    {
      label: 'Fix review',
      scope: {
        contextFile: '/f/context.diff',
        isContextMissing: true,
        isWholeRange: true,
        priorFindingsFile: '/f/prior.json',
      },
      step: 'fix-review-1',
    },
    'base-sha...HEAD'
  );

  const prompt = specs[0]?.prompt ?? '';

  expect(prompt).toContain(
    'Read each changed hunk with its whole enclosing function or section.\n\nThen re-check'
  );
  expect(prompt).toContain('/f/prior.json');
  expect(prompt).not.toContain('/f/context.diff');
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

test.each([
  [{isTimedOut: true}, 'review-1: the review ran out of time'],
  [{}, 'review-1: the review returned no findings list after a retry'],
])(
  'a review whose own retry failed too (%o) parks with no other',
  async (result, message) => {
    const {context, specs} = setup({
      results: [callResult({isOk: false, isRetried: true, ...result})],
    });

    await expect(
      runReview(context, {label: 'Review', step: 'review-1'}, 'base-sha...HEAD')
    ).rejects.toMatchObject({message, verdict: 'parked'});
    expect(specs).toHaveLength(1);
  }
);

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

// A delta run whose seed left `carried` standing.
const carrying = (carried: Partial<RecordFinding>) => {
  const {context} = setup();

  context.state.tier = {
    ancestor: 'a'.repeat(40),
    isSpecialistSeed: false,
    paths: ['src/a.ts'],
    priorFindings: [
      {
        file: 'src/a.ts',
        id: 'review#4',
        outcome: 'recorded',
        severity: 'Minor',
        summary: 'a carried Minor',
        ...carried,
      },
    ],
    reason: 'delta',
    tier: 'delta',
  };

  return context;
};

test('a carried recorded Minor re-reported by id stays recorded and adds no finding', () => {
  const context = carrying({});

  expect(
    addFindings(context, 'review', [
      {file: 'src/a.ts', id: 'review#4', severity: 'Minor', summary: 'again'},
    ])
  ).toEqual([]);
  expect(context.state.findings).toMatchObject([
    {id: 'review#4', outcome: 'recorded', source: 'review'},
  ]);
});

test('a carried recorded Minor raised to Major stays recorded', () => {
  const context = carrying({});

  addFindings(context, 'review', [
    {file: 'src/a.ts', id: 'review#4', severity: 'Major', summary: 'again'},
  ]);

  expect(context.state.findings).toMatchObject([
    {id: 'review#4', outcome: 'recorded'},
  ]);
});

test.each([
  ['a carried fix re-reported', {outcome: 'fixed'}, 'Minor', 'open'],
  ['a carried Minor raised to Critical', {}, 'Critical', 'open'],
] as const)('%s reopens', (_kind, carried, severity, outcome) => {
  const context = carrying(carried);

  addFindings(context, 'review', [
    {file: 'src/a.ts', id: 'review#4', severity, summary: 'again'},
  ]);

  expect(context.state.findings).toMatchObject([{id: 'review#4', outcome}]);
});

test('a carried scope-exceeded Major re-reported reopens with its failure scenario', () => {
  const context = carrying({outcome: 'scope-exceeded', severity: 'Major'});

  addFindings(context, 'review', [
    {
      failure_scenario: 'it fails',
      file: 'src/a.ts',
      id: 'review#4',
      severity: 'Major',
      summary: 'again',
    },
  ]);

  expect(context.state.findings).toMatchObject([
    {failureScenario: 'it fails', id: 'review#4', outcome: 'open'},
  ]);
});

test('a carried scope-exceeded Major a person accepted stays settled when re-reported', () => {
  const context = carrying({
    outcome: 'scope-exceeded',
    severity: 'Major',
    summary: 'parked',
  });

  context.state.everyAccept = [
    {
      finding: {
        file: 'src/a.ts',
        id: 'review#4',
        isSecurity: false,
        number: 1,
        severity: 'Major',
        summary: 'parked',
      },
      reason: 'by design',
    },
  ];
  addFindings(context, 'review', [
    {file: 'src/a.ts', id: 'review#4', severity: 'Major', summary: 'again'},
  ]);

  expect(context.state.findings).toMatchObject([
    {id: 'review#4', outcome: 'scope-exceeded'},
  ]);
  expect(() => {
    settleLeftovers(context);
  }).not.toThrow();
});

test('a carried finding parked open and re-reported is not noted as a failed fix', () => {
  const context = carrying({outcome: 'open', severity: 'Major'});

  addFindings(context, 'review', [
    {file: 'src/a.ts', id: 'review#4', severity: 'Major', summary: 'again'},
  ]);

  expect(context.state.findings).toMatchObject([{outcome: 'open'}]);
  expect(context.state.findings[0]?.notes).not.toContain(
    're-reported after its fix'
  );
});

test("a new finding's id skips the ids an earlier run carried", () => {
  const context = carrying({});

  expect(
    addFindings(context, 'review', [{summary: 'new'}]).map(({id}) => id)
  ).toEqual(['review#5']);
});
