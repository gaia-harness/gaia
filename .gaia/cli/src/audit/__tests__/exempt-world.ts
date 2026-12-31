import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {realEffects} from '../effects.js';
import type {Effects} from '../effects.js';
import {runExempt} from '../exempt.js';
import {machineryArchivePathspecs} from '../machinery.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');

// `GIT_*` is dropped so a hook's environment or the user's config cannot
// redirect the test's repository.
const environment: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  ),
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_AUTHOR_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

export const effects: Effects = {
  ...realEffects,
  run: (command, args, options) =>
    realEffects.run(command, args, {...options, env: environment}),
};

export const APP = 'apps/web/app/page.tsx';

export const PAGE =
  '// Greets\nexport const Page = () => <p className="a">Hi</p>;\n';

export const COMMENTED = PAGE.replace('Greets', 'Says hello');

export const WIKI_STATE = {
  last_consolidated_at: '2026-12-30T12:27:54Z',
  last_consolidated_sha: 'b'.repeat(40),
  last_evaluated_at: '2026-12-30T12:57:23.957Z',
  last_evaluated_sha: 'a'.repeat(40),
  version: 1,
};

export type ExemptWorld = {
  /** The answer for a branch that makes one commit of `edit`. */
  answerFor: (edit: () => void) => Answer & {head: string};
  base: string;
  commit: () => string;
  exempt: (head: string, from?: string) => Answer;
  git: (...args: string[]) => string;
  put: (file: string, text: string | Uint8Array) => void;
  remove: () => void;
  root: string;
  /** Checks out the base commit. */
  startOver: () => void;
};

type Answer = {code: number; output: string};

/**
 * A repository with the real path lists and libraries and the files the cases
 * change, read with real git.
 */
export const exemptWorld = (): ExemptWorld => {
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'exempt-test-')));
  const root = path.join(folder, 'tree');

  const git = (...args: string[]): string =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: environment,
      stdio: 'pipe',
    }).trim();

  const put = (file: string, text: string | Uint8Array): void => {
    mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
    writeFileSync(path.join(root, file), text);
  };

  const commit = (): string => {
    git('add', '-A');
    git('commit', '-qm', 'x', '--no-verify');

    return git('rev-parse', 'HEAD');
  };

  mkdirSync(root);
  execFileSync(
    'bash',
    [
      '-c',
      'set -o pipefail; git -C "$1" archive --format=tar HEAD -- "${@:3}" | tar -x -f - -C "$2"',
      'copy',
      REPOSITORY_ROOT,
      root,
      ...machineryArchivePathspecs(),
      'CLAUDE.md',
      'apps/web/gaia.package.json',
      '.claude/rules',
    ],
    {env: environment}
  );
  // Their own tests only slow each checkout down.
  rmSync(path.join(root, '.gaia/scripts/tests'), {
    force: true,
    recursive: true,
  });
  git('init', '-q', '--initial-branch=main');
  git('config', 'gc.auto', '0');
  git('config', 'maintenance.auto', 'false');
  put(APP, PAGE);
  put('apps/web/app/page.css', '/* a */\np { color: red; }\n');
  put('apps/web/app/content/post.md', 'A post\n');
  put('apps/web/app/pages/docs/intro.md', 'A page\n');
  put('apps/web/README.md', 'About\n');
  put('apps/web/docs/guide.md', 'A guide\n');
  put('apps/web/package.json', '{}\n');
  put('apps/web/test/__fixtures__/a.ts', '// a\nexport const a = 1;\n');
  put('services/api/package.json', '{}\n');
  put('services/api/prompts/system.md', 'You are\n');
  put('docs/guide.md', 'A guide\n');
  put('docs/imported.md', 'Rules\n\n@nested.md\n');
  put('docs/nested.md', 'Rules\n');
  put('docs/agent-style.md', 'Rules\n');
  put('docs/Team Rules.md', 'Rules\n');
  put('docs/linked.md', 'Rules\n');
  put('docs/shared/a.md', 'Rules\n');
  put('docs/data.json', '{"a": 1}\n');
  put('docs/fixtures/a.md', 'A fixture\n');
  put('docs/run.sh', '# a\nexit 0\n');
  put('.changeset/a.md', 'minor\n');
  put(
    'AGENTS.md',
    String.raw`Rules @docs/Agent-Style.md, @docs/Team\ Rules.md`
  );
  symlinkSync(
    '../../docs/linked.md',
    path.join(root, 'services/api/AGENTS.md')
  );
  symlinkSync('../../docs/shared', path.join(root, '.claude/rules/shared'));
  put('CHANGELOG.md', '# Changelog\n');
  put('README.md', '# Hi\n');
  put('wiki/.state.json', JSON.stringify(WIKI_STATE));
  put('wiki/hot.md', 'Hot\n');
  put('wiki/concepts/Named.md', 'Steps\n');
  put('wiki/decisions/Quality Gate.md', 'Steps\n');
  put('wiki/entities/Plain.md', 'A page\n');
  put(
    '.claude/rules/x.md',
    '# X\n\nRead `wiki/concepts/Named.md`. @docs/imported.md\n'
  );

  const base = commit();

  const startOver = (): void => {
    git('checkout', '-qf', '--detach', base);
  };

  const exempt = (
    head: string,
    from = base
  ): {code: number; output: string} => {
    let output = '';
    const code = runExempt(effects, {base: from, head, root}, (text) => {
      output += text;
    });

    return {code, output};
  };

  const answerFor = (
    edit: () => void
  ): {code: number; head: string; output: string} => {
    startOver();
    edit();

    const head = commit();

    return {head, ...exempt(head)};
  };

  return {
    answerFor,
    base,
    commit,
    exempt,
    git,
    put,
    remove: () => {
      rmSync(folder, {force: true, recursive: true});
    },
    root,
    startOver,
  };
};
