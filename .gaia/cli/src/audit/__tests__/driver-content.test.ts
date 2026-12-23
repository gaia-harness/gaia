import {describe, expect, test, vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdirSync, realpathSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../effects.js';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import type {FakeEffects} from './fake-effects.js';
import {argvOf} from './fake-effects.js';
import {
  captureOutput,
  OPTIONS,
  output,
  passingEffects,
  registerDriverDirectories,
} from './index-harness.js';

const temporaryDirectory = registerDriverDirectories();

captureOutput();

// Real git for the driver's content check: a bare origin whose default branch
// holds the genuine bundle, and a main checkout of it. `GIT_*` is dropped so a
// hook's environment or the user's config cannot redirect these repositories.
const isolatedGitEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  ),
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_AUTHOR_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
});

type MainCheckout = {
  bundle: string;
  git: (...args: string[]) => void;
  mainRoot: string;
};

const mainCheckout = (): MainCheckout => {
  const folder = realpathSync(temporaryDirectory());
  const origin = path.join(folder, 'origin.git');
  const mainRoot = path.join(folder, 'main');
  const bundle = path.join(mainRoot, '.gaia/cli/gaia');

  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', mainRoot, ...args], {
      env: isolatedGitEnvironment(),
      stdio: 'pipe',
    });
  };

  mkdirSync(path.dirname(bundle), {recursive: true});
  mkdirSync(origin);
  execFileSync('git', ['init', '--bare', '--initial-branch=main', origin], {
    env: isolatedGitEnvironment(),
    stdio: 'pipe',
  });
  git('init', '--initial-branch=main');
  writeFileSync(bundle, 'genuine driver\n');
  git('add', '.');
  git('commit', '-m', 'genuine');
  git('remote', 'add', 'origin', origin);
  git('push', 'origin', 'main');
  git('remote', 'set-head', 'origin', 'main');

  return {
    bundle,
    git,
    mainRoot,
  };
};

// `passingEffects`, except that git in the main checkout is the real one.
const effectsOnCheckout = (mainRoot: string): FakeEffects => {
  const effects = passingEffects((call) => {
    const [command, ...args] = argvOf(call);

    return command === 'git' && args[1] === mainRoot ?
        realEffects.run(command, args, {env: isolatedGitEnvironment()})
      : undefined;
  });

  return effects;
};

describe('the running driver content', () => {
  test.each<[string, (checkout: MainCheckout) => void]>([
    [
      'overwritten in the working tree',
      ({bundle}) => {
        writeFileSync(bundle, 'forged driver\n');
      },
    ],
    [
      'committed on a pushed branch checked out there',
      ({bundle, git}) => {
        git('switch', '-c', 'feat/forged');
        writeFileSync(bundle, 'forged driver\n');
        git('commit', '-am', 'forged');
        git('push', 'origin', 'feat/forged');
      },
    ],
    [
      'committed locally with the origin/main ref moved onto it',
      ({bundle, git}) => {
        writeFileSync(bundle, 'forged driver\n');
        git('commit', '-am', 'forged');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      },
    ],
  ])(
    "is refused when it differs from origin's default branch: %s",
    async (_name, forge) => {
      const checkout = mainCheckout();
      const {bundle, mainRoot} = checkout;
      const options = {
        ...OPTIONS,
        driver: bundle,
        mainDriver: bundle,
        mainRoot,
      };
      const flow = vi.fn<AuditFlow>(async () => {});

      // The genuine bundle runs, so the refusal below is the forgery's.
      await expect(
        runAudit(effectsOnCheckout(mainRoot), options, flow)
      ).resolves.toBe(0);

      forge(checkout);
      flow.mockClear();
      output.stderr = '';
      const effects = effectsOnCheckout(mainRoot);

      await expect(runAudit(effects, options, flow)).resolves.toBe(2);
      expect(output.stderr).toContain('gaia audit: refused:');
      expect(output.stderr).toContain('.gaia/cli/gaia');
      expect(flow).not.toHaveBeenCalled();
      expect(effects.spawned).toEqual([]);
      expect(
        effects.runs.some(
          (run) => run.command === 'gh' && run.args[0] === 'api'
        )
      ).toBe(false);
    }
  );
});
