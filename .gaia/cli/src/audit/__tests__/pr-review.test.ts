// gaia-line-limit: exempt until this file is split
import {beforeEach, describe, expect, test, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {AuditStop} from '../audit-stop.js';
import type {CallResult, CallSpec} from '../model.js';
import {runPrReview} from '../pr-review.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {APP, exemptWorld, PAGE, effects as realGit} from './exempt-world.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const addFindings = vi.hoisted(() => vi.fn());

vi.mock('../review.js', () => ({addFindings}));

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const MACHINERY = '/machinery';
const TEMP = '/scratch/pr-review-x';

const callResult = (): CallResult => ({
  isOk: true,
  isRateLimited: false,
  record: {} as CallResult['record'],
  result: '',
  structured: undefined,
});

type Setup = {
  calls: Omit<CallSpec, 'deadlineSeconds'>[];
  context: FlowContext;
  effects: FakeEffects;
};

const setup = (options: {
  bundleExit?: number;
  git?: (call: RunCall) => ReturnType<typeof ok> | undefined;
  guardCompare?: number;
  outputs?: (string | undefined)[];
}): Setup => {
  const effects = fakeEffects({
    onRun: (call: RunCall) => {
      // Only a folder inside the run's temp root is made, and the reviewer's
      // scratch folder inside the PR review folder; anywhere else fails.
      if (call.command === 'mktemp') {
        if (call.args[1]?.startsWith(`${TEMP}/`) === true) {
          return ok(`${TEMP}/scratch\n`);
        }

        return call.args[1]?.startsWith('/tmp-root/') === true ?
            ok(`${TEMP}\n`)
          : fail('outside the temp root', 1);
      }

      if (call.command === 'git' && options.git !== undefined) {
        return options.git(call) ?? ok();
      }

      if (call.args[0]?.endsWith('pr-review-bundle.sh')) {
        return (options.bundleExit ?? 0) === 0 ?
            ok(TEMP)
          : fail('no bundle', options.bundleExit);
      }

      if (
        call.args[0]?.endsWith('pr-review-guard.sh') &&
        call.args[1] === 'compare'
      ) {
        return (options.guardCompare ?? 0) === 0 ?
            ok()
          : {exitCode: 1, stderr: '', stdout: 'tree moved\n'};
      }

      return ok();
    },
  });
  const calls: Setup['calls'] = [];
  const outputs = [...(options.outputs ?? ['[]'])];

  effects.files.set('/brief.md', 'the brief');
  effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/pr-review.md`,
    'Bundle: {{BUNDLE}}\nOutput: {{OUTPUT}}\nScratch: {{SCRATCH}}\n'
  );
  effects.files.set(
    `${MACHINERY}/.gaia/audit/prompts/review-delta.md`,
    'Re-check {{PRIOR_FINDINGS_FILE}} against {{CONTEXT_FILE}}.\n'
  );

  const context: FlowContext = {
    auditFolder: '/audit',
    base: 'base',
    branch: 'feat/x',
    briefFile: '/brief.md',
    call: async (spec) => {
      calls.push(spec);

      const output = outputs.shift();

      if (output === undefined) effects.files.delete(`${TEMP}/pr-review.json`);
      else effects.files.set(`${TEMP}/pr-review.json`, output);

      return callResult();
    },
    effects,
    hasRequirements: true,
    isMaintainerRepo: true,
    isUnattendedAutonomy: false,
    machineryRoot: MACHINERY,
    mainRoot: '/main',
    pr: 7,
    preAuditHead: 'a'.repeat(40),
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
    temporaryRoot: '/tmp-root',
  };

  return {calls, context, effects};
};

beforeEach(() => {
  addFindings.mockReset();
  addFindings.mockImplementation((_context, _source, raw: unknown[]) =>
    raw.map((entry, index) => ({entry, id: `pr-review#${index + 1}`}))
  );
});

describe('runPrReview', () => {
  test('reads the findings array the reviewer wrote', async () => {
    const {calls, context} = setup({outputs: ['[{"file":"a.ts"}]']});
    const findings = await runPrReview(context);

    expect(findings).toHaveLength(1);
    expect(addFindings).toHaveBeenCalledWith(context, 'pr-review', [
      {file: 'a.ts'},
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      agent: 'pr-reviewer',
      kind: 'pr-review',
      shape: 'agentWrite',
    });
    expect(calls[0]?.prompt).toBe(
      `Bundle: ${TEMP}/bundle\nOutput: ${TEMP}/pr-review.json\nScratch: ${TEMP}/scratch\n\nTime limit: 900 seconds`
    );
  });

  test('carries the limits on Minors, with the stated design choices inside the bundle, when the merge base has them', async () => {
    const {calls, context, effects} = setup({});

    context.designChoicesFile = '/audit/design-choices.md';
    effects.files.set('/audit/design-choices.md', '- Keep one file\n');
    effects.files.set(
      `${MACHINERY}/.gaia/audit/prompts/minor-limits.md`,
      'Limits on Minors: {{DESIGN_CHOICES_FILE}}\n'
    );
    await runPrReview(context);

    expect(calls[0]?.prompt).toContain(
      `\nLimits on Minors: ${TEMP}/bundle/design-choices.md`
    );
    expect(effects.files.get(`${TEMP}/bundle/design-choices.md`)).toBe(
      '- Keep one file\n'
    );
  });

  test('offers the Note level and a listed Minor when the merge base has their prompts', async () => {
    const {calls, context, effects} = setup({});

    for (const name of ['note', 'record-only', 'review-own-fix']) {
      const relative = `.gaia/audit/prompts/${name}.md`;

      effects.files.set(
        `${MACHINERY}/${relative}`,
        readFileSync(path.join(REPOSITORY_ROOT, relative), 'utf8')
      );
    }

    await runPrReview(context);

    expect(calls[0]?.prompt).toContain('the "severity" "Note"');
    expect(calls[0]?.prompt).toContain('"unnoticed_because"');
  });

  test('replaces the bundle spec with the brief', async () => {
    const {context, effects} = setup({});

    await runPrReview(context);

    expect(effects.files.get(`${TEMP}/bundle/spec.md`)).toBe('the brief');
  });

  test('retries once when no array was written, then reads it', async () => {
    const {calls, context} = setup({outputs: [undefined, '[]']});

    await runPrReview(context);

    expect(calls).toHaveLength(2);
  });

  test('parks when no array is written twice', async () => {
    const {calls, context} = setup({outputs: [undefined, 'not json']});

    await expect(runPrReview(context)).rejects.toMatchObject({
      verdict: 'parked',
    });
    expect(calls).toHaveLength(2);
  });

  test('parks when the bundle fails', async () => {
    const {calls, context} = setup({bundleExit: 2});

    await expect(runPrReview(context)).rejects.toBeInstanceOf(AuditStop);
    expect(calls).toHaveLength(0);
  });

  test('parks when the tree moved during the review', async () => {
    const {context} = setup({guardCompare: 1});

    await expect(runPrReview(context)).rejects.toThrow(/changed the tree/);
  });
});

describe('a narrow run', () => {
  const SINCE = 'd'.repeat(40);
  const HEAD = 'e'.repeat(40);

  const git = (call: RunCall): ReturnType<typeof ok> | undefined => {
    if (call.args.includes('rev-parse')) return ok(`${HEAD}\n`);
    if (call.args.includes('-W')) return ok('@@ the delta hunk @@\n');
    if (call.args.includes('--name-only')) return ok('src/a.ts');

    return undefined;
  };
  const narrowPlan = {
    ancestor: 'c'.repeat(40),
    isSpecialistSeed: true,
    paths: ['src/a.ts'],
    priorFindings: [],
    prReviewedHead: SINCE,
    reason: 'changes since c',
    tier: 'delta' as const,
  };

  test('narrows the bundle to the changes since the last PR review', async () => {
    const {context, effects} = setup({git});

    context.state.tier = narrowPlan;
    await runPrReview(context);

    expect(effects.files.get(`${TEMP}/bundle/diff.patch`)).toBe(
      '@@ the delta hunk @@\n'
    );
    expect(effects.files.get(`${TEMP}/bundle/spec.md`)).toContain(
      `only the changes since ${SINCE.slice(0, 9)}`
    );
    expect(context.state.prReviewedHead).toBe(HEAD);
  });

  test('shows a file a branch commit put back after a catch-up merge, and shows no hunk twice', async () => {
    const world = exemptWorld();

    try {
      const feature = 'apps/web/app/feature.ts';

      world.put(feature, 'export const feature = 1;\n');

      const reviewed = world.commit();

      world.startOver();
      world.put(APP, PAGE.replace('Hi', 'Bye'));

      const base = world.commit();

      world.git('checkout', '-qf', '--detach', reviewed);
      world.git('merge', '-q', '--no-edit', base);
      world.put(APP, PAGE);
      world.put(feature, 'export const feature = 2;\n');
      world.commit();

      const {context, effects} = setup({
        git: ({args, command}) => realGit.run(command, args),
      });

      Object.assign(context, {base, root: world.root});
      context.state.tier = {...narrowPlan, prReviewedHead: reviewed};
      await runPrReview(context);

      const diff = effects.files.get(`${TEMP}/bundle/diff.patch`) ?? '';

      expect(effects.files.get(`${TEMP}/bundle/changed-files.txt`)).toBe(
        `${feature}\n${APP}\n`
      );
      expect(diff).toMatch(/^-.*Bye/m);
      expect(diff.match(/^\+export const feature = 2;/gm)).toHaveLength(1);
    } finally {
      world.remove();
    }
  });

  test('shows once the branch hunk in a file the base branch changed too', async () => {
    const world = exemptWorld();

    try {
      const file = 'apps/web/app/values.ts';
      const values = (first: number, last: number): string =>
        `export const first = ${first};\n// a\n// b\n// c\n// d\nexport const last = ${last};\n`;

      world.put(file, values(0, 0));

      const reviewed = world.commit();

      world.put(file, values(3, 0));

      const base = world.commit();

      world.git('checkout', '-qf', '--detach', reviewed);
      world.put('apps/web/app/feature.ts', 'export const feature = 1;\n');
      world.commit();
      world.git('merge', '-q', '--no-edit', base);
      world.put(file, values(3, 4));
      world.commit();

      const {context, effects} = setup({
        git: ({args, command}) => realGit.run(command, args),
      });

      Object.assign(context, {base, root: world.root});
      context.state.tier = {...narrowPlan, prReviewedHead: reviewed};
      await runPrReview(context);

      expect(
        effects.files
          .get(`${TEMP}/bundle/diff.patch`)
          ?.match(/^\+export const last = 4;/gm)
      ).toHaveLength(1);
      expect(
        effects.files
          .get(`${TEMP}/bundle/diff.patch`)
          ?.match(/^\+export const first = 3;/gm)
      ).toHaveLength(1);
    } finally {
      world.remove();
    }
  });

  test('shows a changelog entry the catch-up merge lost', async () => {
    const world = exemptWorld();

    try {
      world.put('CHANGELOG.md', '# Changelog\n\nOurs\n');

      const reviewed = world.commit();

      world.startOver();
      world.put('CHANGELOG.md', '# Changelog\n\nTheirs\n');

      const base = world.commit();

      world.git('checkout', '-qf', '--detach', reviewed);
      expect(() => world.git('merge', '-q', '--no-edit', base)).toThrow(
        'Command failed'
      );
      world.put('CHANGELOG.md', '# Changelog\n\nOurs\n');
      world.commit();

      const {context, effects} = setup({
        git: ({args, command}) => realGit.run(command, args),
      });

      Object.assign(context, {base, root: world.root});
      context.state.tier = {...narrowPlan, prReviewedHead: reviewed};
      await runPrReview(context);

      expect(effects.files.get(`${TEMP}/bundle/changed-files.txt`)).toBe(
        'CHANGELOG.md\n'
      );
      expect(effects.files.get(`${TEMP}/bundle/diff.patch`)).toMatch(
        /^-Theirs/m
      );
    } finally {
      world.remove();
    }
  });

  test('shows no conflict marker as added after a changelog conflict', async () => {
    const world = exemptWorld();

    try {
      world.put('CHANGELOG.md', '# Changelog\n\nOurs\n');

      const reviewed = world.commit();

      world.startOver();
      world.put('CHANGELOG.md', '# Changelog\n\nTheirs\n');

      const base = world.commit();

      world.git('checkout', '-qf', '--detach', reviewed);
      expect(() => world.git('merge', '-q', '--no-edit', base)).toThrow(
        'Command failed'
      );
      world.put('CHANGELOG.md', '# Changelog\n\nOurs\n\nTheirs\n');
      world.commit();

      const {context, effects} = setup({
        git: ({args, command}) => realGit.run(command, args),
      });

      Object.assign(context, {base, root: world.root});
      context.state.tier = {...narrowPlan, prReviewedHead: reviewed};
      await runPrReview(context);

      const diff = effects.files.get(`${TEMP}/bundle/diff.patch`) ?? '';

      expect(diff).toMatch(/^-<<<<<<</m);
      expect(diff).not.toMatch(/^\+(<<<<<<<|=======|>>>>>>>)/m);
    } finally {
      world.remove();
    }
  });

  test('tells the bundle index its diff and file list start at the earlier review', async () => {
    const {context, effects} = setup({git});

    context.state.tier = narrowPlan;
    await runPrReview(context);

    expect(effects.files.get(`${TEMP}/bundle/bundle.md`)).toContain(
      `diff.patch and changed-files.txt start at ${SINCE.slice(0, 9)}, not at the merge base`
    );
  });

  test('hands the reviewer the earlier findings inside the bundle', async () => {
    const {calls, context, effects} = setup({git});

    context.state.tier = narrowPlan;
    context.state.findings.push({
      category: 'defect',
      failureScenario: '',
      file: 'src/a.ts',
      id: 'review#1',
      isSecurity: false,
      notes: [],
      outcome: 'open',
      severity: 'Major',
      source: 'review',
      summary: 'still standing',
    });
    await runPrReview(context);

    const prior = `${TEMP}/bundle/prior-findings.json`;

    expect(calls[0]?.prompt).toContain(`Re-check ${prior}`);
    expect(effects.files.get(prior)).toContain('review#1');
  });

  test('hands the narrowed review the PR-body findings the seed left', async () => {
    const {context, effects} = setup({git});

    context.state.tier = {
      ...narrowPlan,
      priorFindings: [
        {file: 'PR body', severity: 'Minor', summary: 'the body overclaims'},
        {file: 'src/x.ts', severity: 'Minor', summary: 'a code finding'},
      ],
    };
    await runPrReview(context);

    const prior = effects.files.get(`${TEMP}/bundle/prior-findings.json`);

    expect(prior).toContain('the body overclaims');
    expect(prior).not.toContain('a code finding');
  });

  test('a run holding a security finding reviews the whole pull request', async () => {
    const {context, effects} = setup({git});

    context.state.tier = narrowPlan;
    context.state.findings.push({
      category: 'defect',
      failureScenario: '',
      file: 'src/a.ts',
      id: 'review#1',
      isSecurity: true,
      notes: [],
      outcome: 'open',
      severity: 'Major',
      source: 'review',
      summary: 'a security finding',
    });
    await runPrReview(context);

    expect(effects.files.has(`${TEMP}/bundle/diff.patch`)).toBe(false);
  });

  test('a seed chain with no PR review reviews the whole pull request', async () => {
    const {context, effects} = setup({git});

    context.state.tier = {...narrowPlan, prReviewedHead: undefined};
    await runPrReview(context);

    expect(effects.files.has(`${TEMP}/bundle/diff.patch`)).toBe(false);
  });
});
