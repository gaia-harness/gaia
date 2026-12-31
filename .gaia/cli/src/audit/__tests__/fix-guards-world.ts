import {afterEach, beforeEach} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {AuditStop} from '../audit-stop.js';
import type {Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {fixTreeChecks} from '../fix-guards.js';
import {runFix} from '../fix.js';
import type {Finding, FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {argvOf} from './fake-effects.js';
import {
  finding,
  fixer,
  MACHINERY,
  newWorld,
  scriptedCalls,
  TEMPORARY_ROOT,
  worldEffects,
} from './fix-world.js';

export const APPROVED_SENTENCE =
  'The audit reviews only what changed since its last record.';

export const ENFORCEMENT_PATH = '.claude/hooks/enforced.sh';

export const SPECIALIST_PATH = 'app/sessions/cookie.ts';

export const NOT_FIRED = 'the signal did not fire';

export const FIRED = 'the signal fired';

export const signalsByOutcome = {
  [FIRED]: {
    findingCounts: {critical: 0, major: 0, security: 1},
    firedPaths: [],
    isFired: true,
    reasons: ['the review raised 1 security finding'],
  },
  [NOT_FIRED]: {
    findingCounts: {critical: 0, major: 0, security: 0},
    firedPaths: [],
    isFired: false,
    reasons: [],
  },
};

const scratchPaths = {root: '', scratch: ''};

// git reads an empty `-C` path as the working directory, and a path joined to an
// empty root is relative to it, so a helper run with no scratch repository would
// write and commit in the developer's checkout.
const readScratchPath = (name: keyof typeof scratchPaths): string => {
  if (scratchPaths[name] === '') {
    throw new Error(
      'No scratch repository: call useScratchRepository() in the test file.'
    );
  }

  return scratchPaths[name];
};

// The current test's repository and the folder that holds it.
export const repository = {
  get root(): string {
    return readScratchPath('root');
  },
  get scratch(): string {
    return readScratchPath('scratch');
  },
};

export const git = (...args: string[]): void => {
  const result = spawnSync('git', ['-C', repository.root, ...args], {
    encoding: 'utf8',
  });

  if (result.status !== 0) throw new Error(result.stderr);
};

export const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(path.join(repository.root, file)), {recursive: true});
  writeFileSync(path.join(repository.root, file), text);
};

export const context = (approved: string): FlowContext => {
  const approvedFile = path.join(repository.scratch, 'approved.md');

  writeFileSync(approvedFile, approved);

  return {
    approvedFile,
    auditFolder: repository.scratch,
    base: 'HEAD',
    branch: 'feat/x',
    briefFile: path.join(repository.scratch, 'brief.md'),
    call: async () => {
      throw new Error('no model call');
    },
    effects: realEffects,
    hasRequirements: false,
    isMaintainerRepo: false,
    isUnattendedAutonomy: false,
    machineryRoot: repository.scratch,
    mainRoot: repository.scratch,
    pr: 1,
    preAuditHead: 'HEAD',
    root: repository.root,
    runFolder: repository.scratch,
    state: emptyAuditState(),
    temporaryRoot: TEMPORARY_ROOT,
  };
};

// Gives each test its own committed repository at `repository.root`.
export const useScratchRepository = (): void => {
  beforeEach(() => {
    scratchPaths.scratch = mkdtempSync(path.join(os.tmpdir(), 'fix-guards-'));
    scratchPaths.root = path.join(scratchPaths.scratch, 'repo');
    mkdirSync(repository.root);
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    write('wiki/page.md', `# Page\n\n${APPROVED_SENTENCE}\n`);
    write('src/a.ts', 'export const a = 1; // one\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    // The merge-base copies that name no protected or enforcement path here.
    mkdirSync(path.join(repository.scratch, '.gaia/scripts'), {
      recursive: true,
    });
    writeFileSync(
      path.join(repository.scratch, '.gaia/scripts/autonomy-lib.sh'),
      'autonomy_protected_globs() { printf "guarded/**"; }\nautonomy_protected_match() { return 1; }\n'
    );
    writeFileSync(
      path.join(
        repository.scratch,
        '.gaia/scripts/audit-fix-verify-state-lib.sh'
      ),
      "ENFORCEMENT_PATHS=('enforced.sh')\n"
    );
  });

  afterEach(() => {
    rmSync(repository.scratch, {force: true, recursive: true});
  });
};

export const commitFile = (file: string, subject: string): void => {
  write(file, `${subject}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', subject);
};

export const refusalOf = (flow: FlowContext): string | undefined =>
  fixTreeChecks.map((check) => check(flow)?.message).find(Boolean);

// A default audit whose specialist-audit signal, read at `signalHead`, did
// not fire.
export const unoffered = (base: string, signalHead: string): FlowContext => {
  const flow = {...context(''), base};

  flow.state.route = 'default';
  flow.state.signalHead = signalHead;
  flow.state.specialistAuditSignal = {
    findingCounts: {critical: 0, major: 0, security: 0},
    firedPaths: [],
    isFired: false,
    reasons: [],
  };

  return flow;
};

export const commit = (file: string, text: string): void => {
  write(file, text);
  git('add', '-A');
  git('commit', '-q', '-m', file);
};

// The edit a later fix makes to a signal path.
export const rewrite =
  (text: string) =>
  (file: string): void => {
    write(file, text);
  };

// Commits `before` so that the branch, what lies past `merge-base`, either
// changes `file` or changes only another one.
export const commitBranch = (
  file: string,
  before: string,
  isChangedByBranch: boolean
): void => {
  if (!isChangedByBranch) commit(file, before);
  git('branch', 'merge-base');

  if (isChangedByBranch) commit(file, before);
  else commit('src/branch.ts', '// branch\n');
};

// Every git call but the push runs for real; there is no remote to push to.
const isRealGit = (command: string, args: readonly string[]): boolean =>
  command === 'git' && !args.includes('push');

// Runs one real fix, with git on the scratch repo and the model, verifier,
// gate and push scripted, and returns the commits it added.
/* eslint-disable max-params -- a test helper that only test cases call, positionally */
export const runLaterFix = async (
  flow: FlowContext,
  label: string,
  edit: () => void,
  signalPaths: {
    enforced?: string[];
    isListUnread?: boolean;
    specialist?: string[];
  } = {},
  findings: readonly Finding[] = [finding()],
  onEvents?: (events: string) => void
): Promise<{
  commits: string[];
  parked: string | undefined;
  refusal: string | undefined;
}> => {
  const world = newWorld({enforcementPaths: signalPaths.enforced ?? []});
  const scripted = worldEffects(world);

  if (signalPaths.specialist !== undefined) {
    scripted.files.set(
      `${MACHINERY}/.gaia/audit/path-classes.json`,
      JSON.stringify({schema: 1, specialist: signalPaths.specialist})
    );
  }

  const effects: Effects = {
    ...scripted,
    readFile: (file) => scripted.files.get(file) ?? realEffects.readFile(file),
    run: (command, args, options) => {
      // The run's audit folder is real, so a folder made there is too.
      const isReal =
        isRealGit(command, args) ||
        args.some((argument) => argument.startsWith(`${repository.scratch}/`));
      const result = (isReal ? realEffects : scripted).run(
        command,
        args,
        options
      );

      return signalPaths.isListUnread && args[2] === 'enforcement-paths' ?
          {...result, exitCode: 1}
        : result;
    },
    runAsync: async (command, args, options) => {
      const argv = argvOf({args, command});

      return isRealGit(argv[0] ?? '', argv) ?
          realEffects.run('git', argv.slice(1))
        : scripted.runAsync(command, args, options);
    },
  };
  const {call} = scriptedCalls([
    (spec) => {
      edit();

      // A fixer declares the files it adds, or the gate refuses them.
      const added = realEffects
        .run('git', [
          '-C',
          repository.root,
          'ls-files',
          '--others',
          '--exclude-standard',
        ])
        .stdout.split('\n')
        .filter(Boolean);

      return fixer(world, scripted, {declared: ['src/a.ts', ...added]})(spec);
    },
  ]);
  const head = (): string =>
    realEffects
      .run('git', ['-C', repository.root, 'rev-parse', 'HEAD'])
      .stdout.trim();
  const before = head();

  let refusal: string | undefined;
  let parked: string | undefined;

  try {
    const outcome = await runFix(
      {
        ...flow,
        branch: realEffects
          .run('git', ['-C', repository.root, 'branch', '--show-current'])
          .stdout.trim(),
        call,
        effects,
        machineryRoot: MACHINERY,
        preAuditHead: before,
      },
      label,
      findings
    );

    refusal = outcome.abandoned?.guard?.kind;
  } catch (error) {
    // An unoffered path parks the run, naming the path.
    if (!(error instanceof AuditStop)) throw error;

    refusal = 'unoffered-machinery';
    parked = error.message;
  }

  onEvents?.(scripted.files.get(`${flow.auditFolder}/events.jsonl`) ?? '');

  return {
    commits: realEffects
      .run('git', [
        '-C',
        repository.root,
        'log',
        '--format=%s',
        `${before}..HEAD`,
      ])
      .stdout.split('\n')
      .filter(Boolean),
    parked,
    refusal,
  };
};
/* eslint-enable max-params */

export const MACHINERY_SCRIPT = '.gaia/scripts/audit-light-route.sh';

// The signal read the head before `MACHINERY_SCRIPT`'s only branch change,
// which a later fix committed.
export const driverChanged = ({isUncommitted = true} = {}): FlowContext => {
  commit(MACHINERY_SCRIPT, 'echo one\n');
  git('branch', 'merge-base');
  git('branch', 'signal-read');
  commit(MACHINERY_SCRIPT, 'echo two\n');
  if (isUncommitted) write(MACHINERY_SCRIPT, 'echo three\n');

  return unoffered('merge-base', 'signal-read');
};

export const OTHER_MACHINERY_SCRIPT = '.gaia/scripts/audit-fix-verify.sh';
