import {vi} from 'vitest';
import {cpSync, mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import {execGaiaGit} from '../../util/git-env.js';
import {realEffects} from '../effects.js';
import {CLI_BUNDLE_CHECK} from '../machinery.js';
import {scopePrompt} from '../scope-prompt.js';
import {fixReviewRange} from '../scoped-review.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {write} from './gate-manifest-repo.js';

// A real repository, and stand-in machinery scripts that bash really runs, so
// what git lists and what the check's exit code means are their own answers.
const temporaryDirectory = registerTemporaryDirectories('gaia-fix-review-');

export const BUNDLE = '.gaia/cli/gaia';

export const ENFORCED = '.gaia/scripts/gate.sh';

export const PROTECTED_CODE = '.gaia/scripts/guard.sh';

export const PROTECTED_PROSE = '.claude/rules/naming.md';

export const ENFORCEMENT_LIST = '.gaia/scripts/audit-fix-verify-state-lib.sh';

export const PROTECTED_LIST = '.gaia/autonomy-protected-paths.json';
const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');

export const DELTA_PROMPT = '.gaia/audit/prompts/review-delta.md';

export const auditWorld = ({check = 'exit 0'}: {check?: string} = {}) => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');

  const scratch = temporaryDirectory();
  const root = path.join(scratch, 'tree');
  const machineryRoot = path.join(scratch, 'machinery');
  const auditFolder = path.join(scratch, 'audit');

  const git = (...args: string[]): string =>
    execGaiaGit(
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
      root
    );

  const commit = (): string => {
    git('add', '-A');
    git('commit', '-qm', 'change');

    return git('rev-parse', 'HEAD');
  };

  mkdirSync(auditFolder);
  write(machineryRoot, CLI_BUNDLE_CHECK, `${check}\n`);
  write(
    machineryRoot,
    '.gaia/scripts/autonomy-lib.sh',
    [
      `autonomy_protected_globs() { cat "$1/${PROTECTED_LIST}"; }`,
      'autonomy_protected_match() { grep -qxF -- "$1" <<< "$2"; }',
      '',
    ].join('\n')
  );

  for (const shipped of ['.gaia/audit/checklists', '.gaia/audit/prompts']) {
    cpSync(
      path.join(REPOSITORY_ROOT, shipped),
      path.join(machineryRoot, shipped),
      {recursive: true}
    );
  }

  for (const tree of [machineryRoot, root]) {
    write(tree, ENFORCEMENT_LIST, `ENFORCEMENT_PATHS=(\n'${ENFORCED}'\n)\n`);
    write(
      tree,
      PROTECTED_LIST,
      `${[BUNDLE, PROTECTED_CODE, PROTECTED_PROSE].join('\n')}\n`
    );
  }

  git('init', '-q');
  write(root, '.gitattributes', `${BUNDLE} linguist-generated -diff\n`);
  write(root, BUNDLE, 'built 1\n');
  write(root, '.gaia/cli/src/a.ts', 'const a = 1;\n');
  write(root, '.gaia/cli/src/b.ts', 'const b = 1;\n');
  write(root, '.gaia/cli/src/dropped.ts', 'const dropped = 1;\n');

  const base = commit();
  const context = {
    auditFolder,
    base,
    effects: realEffects,
    machineryRoot,
    preAuditHead: base,
    root,
    state: emptyAuditState(),
  } as unknown as FlowContext;

  /** Commits `edit` as the run's next fix, as the fix step records it. */
  const fix = (edit: () => void) => {
    const before = git('rev-parse', 'HEAD');

    edit();

    const after = commit();

    context.state.fixes.push({
      after,
      before,
      isCommitted: true,
      label: 'fix',
      outcome: 'committed',
      round: context.state.fixes.length + 1,
    });

    return {after, before};
  };

  return {commit, context, fix, machineryRoot, root};
};

export type AuditWorld = ReturnType<typeof auditWorld>;

export const editSource = ({root}: AuditWorld, file = 'a'): void => {
  write(root, `.gaia/cli/src/${file}.ts`, `const ${file} = 2;\n`);
};

export const rebuild = ({root}: AuditWorld): void => {
  write(root, BUNDLE, 'built 2\n');
};

export const review = (
  world: AuditWorld,
  fix: {after: string; before: string}
): ReturnType<typeof fixReviewRange> =>
  fixReviewRange(world.context, 'fix-review-1', fix);

export const promptOf = (
  {context}: AuditWorld,
  {scope}: ReturnType<typeof fixReviewRange>
): string => (scope === undefined ? '' : scopePrompt(context, scope));

/** The summaries of the earlier findings the review is handed. */
export const priorSummaries = ({
  scope,
}: ReturnType<typeof fixReviewRange>): string[] =>
  (
    JSON.parse(readFileSync(scope?.priorFindingsFile ?? '', 'utf8')) as {
      summary: string;
    }[]
  ).map(({summary}) => summary);
