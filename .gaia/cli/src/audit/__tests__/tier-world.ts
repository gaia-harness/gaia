/** A real repository, merge-base machinery and record folder for the planner. */
import {afterEach, beforeEach} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import {recordDirectory} from '../record.js';
import type {AuditRecord} from '../record.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';

export const DRIVER = '/main/.gaia/cli/gaia';
const PR = 7;

export const CODE = [
  'export const read = (id: string): string => {',
  '  // Reads the id once.',
  '  return id;',
  '};',
  '',
].join('\n');

type Paths = {
  base: string;
  machineryRoot: string;
  mainRoot: string;
  root: string;
  scratch: string;
};

/**
 * Registers the setup and teardown of one world per test: `base` holds a
 * README and an instruction file, and a `feature` branch adds `src/read.ts`.
 */
export const createTierWorld = () => {
  const paths: Paths = {
    base: '',
    machineryRoot: '',
    mainRoot: '',
    root: '',
    scratch: '',
  };

  const git = (...args: string[]): string => {
    const result = spawnSync('git', ['-C', paths.root, ...args], {
      encoding: 'utf8',
    });

    if (result.status !== 0) throw new Error(result.stderr);

    return result.stdout.trim();
  };

  const write = (file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(paths.root, file)), {recursive: true});
    writeFileSync(path.join(paths.root, file), text);
  };

  const commit = (message: string): string => {
    git('add', '-A');
    git('commit', '-q', '-m', message);

    return git('rev-parse', 'HEAD');
  };

  const writeMachinery = (file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(paths.machineryRoot, file)), {
      recursive: true,
    });
    writeFileSync(path.join(paths.machineryRoot, file), text);
  };

  const writeRecord = (record: Partial<AuditRecord> & {head: string}): void => {
    const directory = recordDirectory(paths.mainRoot);

    mkdirSync(directory, {recursive: true});
    writeFileSync(
      path.join(directory, `record-${record.head}.json`),
      JSON.stringify({
        audit_folder: '/audit',
        base: paths.base,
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
    auditFolder: path.join(paths.scratch, 'audit'),
    base: paths.base,
    briefFile: path.join(paths.scratch, 'brief.md'),
    call: async () => {
      throw new Error('the plan never calls a model');
    },
    effects: realEffects,
    hasRequirements: false,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: paths.machineryRoot,
    mainRoot: paths.mainRoot,
    pr: PR,
    preAuditHead: git('rev-parse', 'HEAD'),
    root: paths.root,
    runFolder: path.join(paths.scratch, 'run'),
    state: emptyAuditState(),
  });

  beforeEach(() => {
    paths.scratch = mkdtempSync(path.join(os.tmpdir(), 'tier-'));
    paths.root = path.join(paths.scratch, 'repo');
    paths.machineryRoot = path.join(paths.scratch, 'machinery');
    paths.mainRoot = path.join(paths.scratch, 'main');
    mkdirSync(paths.root);
    mkdirSync(path.join(paths.scratch, 'audit'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    write('README.md', '# Repo\n');
    write(
      '.claude/rules/rule.md',
      'Read wiki/concepts/Named Page.md first, then `wiki/concepts/Local Sync (Concept).md`.\nPages in wiki/concepts follow wiki/concepts/Followed Page.md.\nFollow wiki/Team Docs (internal)/Deploy.md.\n'
    );
    paths.base = commit('base');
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
    rmSync(paths.scratch, {force: true, recursive: true});
  });

  return Object.assign(paths, {commit, context, git, write, writeRecord});
};
