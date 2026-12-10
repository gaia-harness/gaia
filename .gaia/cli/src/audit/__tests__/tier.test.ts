import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {recordDirectory} from '../record.js';
import type {AuditRecord} from '../record.js';
import {writeReviewScope} from '../review-scope.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {planTier} from '../tier.js';

const DRIVER = '/main/.gaia/cli/gaia';
const PR = 7;

let scratch: string;
let root: string;
let machineryRoot: string;
let mainRoot: string;
let base: string;

const git = (...args: string[]): string => {
  const result = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8'});

  if (result.status !== 0) throw new Error(result.stderr);

  return result.stdout.trim();
};

const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
  writeFileSync(path.join(root, file), text);
};

const commit = (message: string): string => {
  git('add', '-A');
  git('commit', '-q', '-m', message);

  return git('rev-parse', 'HEAD');
};

const writeMachinery = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(machineryRoot, file)), {recursive: true});
  writeFileSync(path.join(machineryRoot, file), text);
};

const writeRecord = (record: Partial<AuditRecord> & {head: string}): void => {
  const directory = recordDirectory(mainRoot);

  mkdirSync(directory, {recursive: true});
  writeFileSync(
    path.join(directory, `record-${record.head}.json`),
    JSON.stringify({
      audit_folder: '/audit',
      base,
      driver: DRIVER,
      findings: [],
      pr: PR,
      reason: 'clean',
      reviewed: true,
      route: 'default',
      route_reason: 'one review',
      schema: 1,
      security_park: false,
      tier: 'full',
      verdict: 'clean',
      written_at: '2026-12-10T00:00:00.000Z',
      ...record,
    })
  );
};

const context = (): FlowContext => ({
  auditFolder: path.join(scratch, 'audit'),
  base,
  briefFile: path.join(scratch, 'brief.md'),
  call: async () => {
    throw new Error('the plan never calls a model');
  },
  effects: realEffects,
  hasRequirements: false,
  isMaintainerRepo: false,
  isUnattendedAutonomy: false,
  machineryRoot,
  mainRoot,
  pr: PR,
  preAuditHead: git('rev-parse', 'HEAD'),
  root,
  runFolder: path.join(scratch, 'run'),
  state: emptyAuditState(),
});

const CODE = [
  'export const read = (id: string): string => {',
  '  // Reads the id once.',
  '  return id;',
  '};',
  '',
].join('\n');

beforeEach(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), 'tier-'));
  root = path.join(scratch, 'repo');
  machineryRoot = path.join(scratch, 'machinery');
  mainRoot = path.join(scratch, 'main');
  mkdirSync(root);
  mkdirSync(path.join(scratch, 'audit'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  write('README.md', '# Repo\n');
  write('.claude/rules/rule.md', 'Read wiki/concepts/Named Page.md first.\n');
  base = commit('base');
  git('checkout', '-q', '-b', 'feature');
  write('src/read.ts', CODE);
  commit('feature');

  writeMachinery(
    '.gaia/audit/path-classes.json',
    JSON.stringify({instruction: ['.claude/**'], schema: 1})
  );
  writeMachinery('.gaia/audit/prompts/review-delta.md', '{{CONTEXT_FILE}}\n');
  // Protected: anything under guarded/. Enforcement: enforced.sh.
  writeMachinery(
    '.gaia/scripts/autonomy-lib.sh',
    'autonomy_protected_globs() { printf "guarded/**"; }\nautonomy_protected_match() { case "$1" in guarded/*) return 0 ;; esac; return 1; }\n'
  );
  writeMachinery(
    '.gaia/scripts/audit-fix-verify-state-lib.sh',
    "ENFORCEMENT_PATHS=('enforced.sh')\n"
  );
});

afterEach(() => {
  rmSync(scratch, {force: true, recursive: true});
});

describe('planTier', () => {
  test('a first run, with no earlier record, audits in full', () => {
    expect(planTier(context(), DRIVER)).toEqual({
      reason: 'no earlier record on this branch',
      tier: 'full',
    });
  });

  test('a code change after a parked record reviews only the delta, carrying the record findings', () => {
    const parked = git('rev-parse', 'HEAD');
    const finding = {
      file: 'src/read.ts',
      line: 2,
      severity: 'Major',
      summary: 'off by one',
    };

    writeRecord({
      findings: [finding as never],
      head: parked,
      verdict: 'parked',
    });
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    commit('fix');

    expect(planTier(context(), DRIVER)).toEqual({
      ancestor: parked,
      isPrReviewed: false,
      isSpecialistSeed: false,
      paths: ['src/read.ts'],
      priorFindings: [finding],
      reason: `changes since ${parked.slice(0, 9)}`,
      tier: 'delta',
    });
  });

  test('a comment-only change after a clean record is the prose tier', () => {
    const clean = git('rev-parse', 'HEAD');

    writeRecord({head: clean, pr_reviewed: true});
    write('src/read.ts', CODE.replace('once', 'exactly once'));
    write('wiki/page.md', 'A new page.\n');
    commit('words');

    expect(planTier(context(), DRIVER)).toMatchObject({
      isPrReviewed: true,
      paths: ['src/read.ts', 'wiki/page.md'],
      tier: 'prose',
    });
  });

  test('a comment-only change after a parked record is still a delta: prose runs only after clean', () => {
    writeRecord({head: git('rev-parse', 'HEAD'), verdict: 'parked'});
    write('src/read.ts', CODE.replace('once', 'exactly once'));
    commit('words');

    expect(planTier(context(), DRIVER).tier).toBe('delta');
  });

  test.each([
    ['instruction prose', '.claude/rules/rule.md', 'Read it twice.\n'],
    [
      'a wiki page an instruction file names',
      'wiki/concepts/Named Page.md',
      'Changed.\n',
    ],
  ])('%s is never the prose tier', (_kind, file, text) => {
    writeRecord({head: git('rev-parse', 'HEAD')});
    write(file, text);
    commit('instruction');

    expect(planTier(context(), DRIVER).tier).toBe('delta');
  });

  test('a catch-up merge leaves the base branch paths out and rules out the prose tier', () => {
    const clean = git('rev-parse', 'HEAD');

    writeRecord({head: clean});
    git('checkout', '-q', 'main');
    write('main-only.ts', 'export const x = 1;\n');
    commit('main moves');
    git('checkout', '-q', 'feature');
    git('merge', '-q', '--no-edit', 'main');
    write('src/read.ts', CODE.replace('once', 'exactly once'));
    commit('words');

    // The merge base moves with the catch-up merge.
    base = git('merge-base', 'HEAD', 'main');

    expect(planTier(context(), DRIVER)).toMatchObject({
      paths: ['src/read.ts'],
      tier: 'delta',
    });
  });

  test.each([
    ['a protected path', 'guarded/x.ts', 'guarded/x.ts is protected'],
    [
      'an enforcement path',
      'enforced.sh',
      'enforced.sh is an enforcement path',
    ],
  ])('a delta touching %s audits in full', (_kind, file, reason) => {
    writeRecord({head: git('rev-parse', 'HEAD'), verdict: 'parked'});
    write(file, 'x\n');
    commit('touch');

    expect(planTier(context(), DRIVER)).toEqual({reason, tier: 'full'});
  });

  test('a park on a security finding audits in full', () => {
    const head = git('rev-parse', 'HEAD');

    writeRecord({head, security_park: true, verdict: 'parked'});
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    commit('fix');

    expect(planTier(context(), DRIVER)).toEqual({
      reason: `the run on ${head.slice(0, 9)} parked on a security finding`,
      tier: 'full',
    });
  });

  test.each([
    ['another pull request', {pr: 8}],
    ['another driver', {driver: '/branch/.gaia/cli/gaia'}],
    ['an interrupted run', {verdict: 'interrupted' as const}],
  ])('a record from %s is not an ancestor', (_kind, override) => {
    writeRecord({head: git('rev-parse', 'HEAD'), ...override});
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    commit('fix');

    expect(planTier(context(), DRIVER).tier).toBe('full');
  });

  test.each([
    ['whose review never finished', {}, 'stopped before its review finished'],
    [
      'that left a fix commit unread',
      {fix_unreviewed: true},
      'left a fix commit no review read',
    ],
  ])('a record from a run %s audits in full', (_kind, fields, why) => {
    const head = git('rev-parse', 'HEAD');

    writeRecord({head, reviewed: false, verdict: 'parked', ...fields});
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    commit('fix');

    expect(planTier(context(), DRIVER)).toEqual({
      reason: `the run on ${head.slice(0, 9)} ${why}`,
      tier: 'full',
    });
  });

  test('the delta after a record with an unread fix commit starts at the head its last review read', () => {
    const reviewed = git('rev-parse', 'HEAD');

    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    writeRecord({head: commit('unread fix'), reviewed_head: reviewed});
    write('src/other.ts', 'export const other = 1;\n');
    commit('more');

    expect(planTier(context(), DRIVER)).toMatchObject({
      ancestor: reviewed,
      paths: ['src/other.ts', 'src/read.ts'],
      tier: 'delta',
    });
  });

  test('a specialist run after a default record keeps its PR review to the changes since the last specialist one', () => {
    const specialist = git('rev-parse', 'HEAD');

    writeRecord({
      head: specialist,
      pr_reviewed: true,
      route: 'specialist',
      written_at: '2026-12-09T00:00:00.000Z',
    });
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    writeRecord({head: commit('default run'), pr_reviewed: true});
    write('src/other.ts', 'export const other = 1;\n');
    commit('more');

    expect(planTier(context(), DRIVER, {isSpecialist: true})).toMatchObject({
      prReviewSince: {
        ancestor: specialist,
        paths: ['src/other.ts', 'src/read.ts'],
      },
      tier: 'full',
    });
  });

  test('a plan carries the head the last PR review in the chain read', () => {
    const prReviewedHead = 'd'.repeat(40);

    writeRecord({
      head: git('rev-parse', 'HEAD'),
      pr_reviewed: true,
      pr_reviewed_head: prReviewedHead,
      route: 'specialist',
      verdict: 'parked',
    });
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    commit('fix');

    expect(planTier(context(), DRIVER, {isSpecialist: true})).toMatchObject({
      isPrReviewed: true,
      prReviewedHead,
      tier: 'delta',
    });
  });

  test.each([
    ['default', 'full'],
    ['specialist', 'delta'],
  ] as const)('a specialist run after a %s record plans %s', (route, tier) => {
    writeRecord({head: git('rev-parse', 'HEAD'), route, verdict: 'parked'});
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    commit('fix');

    expect(planTier(context(), DRIVER, {isSpecialist: true}).tier).toBe(tier);
  });

  test('a mode change alone is never the prose tier', () => {
    writeRecord({head: git('rev-parse', 'HEAD')});
    chmodSync(path.join(root, 'src/read.ts'), 0o755);
    commit('chmod');

    expect(planTier(context(), DRIVER).tier).toBe('delta');
  });

  test('an unreadable grep of the instruction files rules out the prose tier', () => {
    writeRecord({head: git('rev-parse', 'HEAD')});
    write('wiki/page.md', 'A new page.\n');
    commit('words');

    const flow = context();

    flow.effects = {
      ...realEffects,
      run: (command, args, options) =>
        args.includes('grep') ?
          {exitCode: 128, stderr: 'fatal', stdout: ''}
        : realEffects.run(command, args, options),
    };

    expect(planTier(flow, DRIVER).tier).toBe('delta');
  });

  test('a record written before tiers audits in full', () => {
    const head = git('rev-parse', 'HEAD');

    writeRecord({findings: undefined, head, security_park: undefined});
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    commit('fix');

    expect(planTier(context(), DRIVER).reason).toBe(
      `the record for ${head.slice(0, 9)} predates scoped reruns`
    );
  });

  test.each([
    ['no path classes', '.gaia/audit/path-classes.json'],
    ['no scoped review prompt', '.gaia/audit/prompts/review-delta.md'],
  ])('a merge base with %s audits in full', (_kind, file) => {
    writeRecord({head: git('rev-parse', 'HEAD'), verdict: 'parked'});
    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));
    commit('fix');
    rmSync(path.join(machineryRoot, file));

    expect(planTier(context(), DRIVER).tier).toBe('full');
  });
});

describe('writeReviewScope', () => {
  test('widens each hunk to its whole enclosing function and writes the findings beside it', () => {
    const before = git('rev-parse', 'HEAD');

    write('src/read.ts', CODE.replace('return id;', 'return id.trim();'));

    const after = commit('fix');
    const flow = context();
    const scope = writeReviewScope(flow, {
      from: before,
      label: 'review',
      paths: ['src/read.ts'],
      priorFindings: [{file: 'src/read.ts', severity: 'Minor', summary: 's'}],
      to: after,
    });

    expect(scope).toBeDefined();

    const diff = readFileSync(scope?.contextFile ?? '', 'utf8');

    expect(diff).toContain(' export const read = (id: string): string => {');
    expect(diff).toContain('+  return id.trim();');
    expect(
      JSON.parse(readFileSync(scope?.priorFindingsFile ?? '', 'utf8'))
    ).toEqual([{file: 'src/read.ts', severity: 'Minor', summary: 's'}]);
  });
});
