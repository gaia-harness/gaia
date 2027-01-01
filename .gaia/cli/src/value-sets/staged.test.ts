import {afterEach, describe, expect, test, vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {MAX_GIT_BUFFER_BYTES} from '../util/git-buffer.js';
import {buildTree, execute, removeTrees} from './tree-fixture.js';

afterEach(() => {
  vi.unstubAllEnvs();
  removeTrees();
});

describe('gaia value-sets --staged', () => {
  test('a staged run reads what the commit will hold: the files, the exclusions and the manifest, from the index git names', () => {
    const first = "export const MODES = ['light', 'dark', 'system'];\n";
    const copy = '#!/usr/bin/env bash\nmodes=(light dark system)\n';
    const root = buildTree({'a.ts': first, 'bin/copy': copy});

    const write = (relative: string, text: string): void => {
      mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
      writeFileSync(path.join(root, relative), text);
    };

    const stage = (...paths: string[]): void => {
      execFileSync('git', ['add', '--', ...paths], {cwd: root});
    };
    const codes = (): {staged: number; workingTree: number} => ({
      staged: execute(root, ['--staged']).code,
      workingTree: execute(root).code,
    });

    // An untracked copy is not in the commit.
    stage('a.ts');
    expect(codes()).toEqual({staged: 0, workingTree: 1});

    // A staged copy is, though the working tree no longer holds it.
    stage('bin/copy');
    write('bin/copy', '#!/usr/bin/env bash\necho fixed\n');
    expect(codes()).toEqual({staged: 1, workingTree: 0});
    expect(execute(root, ['--staged']).stdout).toContain('modes (bin/copy:2)');

    // An exclusion or a manifest counts once it is staged.
    write('bin/copy', copy);
    write(
      '.gaia/value-sets.json',
      '{"version":1,"exclude":[{"path":"bin/**","reason":"frozen"}]}'
    );
    expect(codes()).toEqual({staged: 1, workingTree: 0});
    stage('.gaia/value-sets.json');
    expect(codes()).toEqual({staged: 0, workingTree: 0});
    write('.gaia/value-sets.json', '{"version":1}');
    write('.gaia/manifest.json', '{"files":{"a.ts":{},"bin/copy":{}}}');
    stage('.gaia/value-sets.json');
    expect(codes()).toEqual({staged: 1, workingTree: 0});
    stage('.gaia/manifest.json');
    expect(codes()).toEqual({staged: 0, workingTree: 0});

    // `git commit <path>` gives the hook an index of its own.
    vi.stubEnv('GIT_INDEX_FILE', path.join(root, '.git/other-index'));
    stage('a.ts', 'bin/copy');
    expect(codes().staged).toBe(1);

    expect(execute(root, ['--staged', '--config', 'x.json']).stderr).toBe(
      'value-sets: cannot run: --config and --staged cannot be used together\n'
    );
  });

  test('a staged run passes a tracked binary without an extension that is larger than the git output buffer', () => {
    const root = buildTree({
      'a.ts': "export const MODES = ['light', 'dark', 'system'];\n",
      'bin/blob': '\0'.repeat(MAX_GIT_BUFFER_BYTES + 1),
    });

    execFileSync('git', ['add', '--', 'a.ts', 'bin/blob'], {cwd: root});

    expect(execute(root, ['--staged'])).toMatchObject({code: 0, stderr: ''});
  });

  test('a staged run that reads a single file passes while git writes trace lines to stderr', () => {
    const root = buildTree({'.gaia/value-sets.json': '{"version":1}'});

    execFileSync('git', ['add', '--', '.gaia/value-sets.json'], {cwd: root});
    vi.stubEnv('GIT_TRACE2', '1');

    expect(execute(root, ['--staged'])).toMatchObject({code: 0, stderr: ''});
  });

  test('a staged run that cannot read its scope holds up only a commit that changes a file it reads', () => {
    const root = buildTree(
      {'a.ts': 'export const x = 1;\n', 'bin/tool': '#!/bin/sh\necho 1\n'},
      {linkTypescript: false}
    );

    const git = (...argv: string[]): void => {
      execFileSync(
        'git',
        ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...argv],
        {cwd: root, stdio: 'ignore'}
      );
    };

    git('add', '-A');
    expect(execute(root, ['--staged']).code).toBe(2);
    git('commit', '--quiet', '--no-verify', '-m', 'base');

    const codeAfter = (change: () => void): number => {
      git('reset', '--hard', '--quiet');
      change();
      git('add', '-A');

      return execute(root, ['--staged']).code;
    };

    const write = (relative: string, text: string) => () => {
      mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
      writeFileSync(path.join(root, relative), text);
    };

    expect({
      deletedShellWithoutExtension: codeAfter(() => {
        rmSync(path.join(root, 'bin/tool'));
      }),
      docs: codeAfter(write('docs/note.md', '# note\n')),
      exclusions: codeAfter(write('.gaia/value-sets.json', '{"version":1}')),
      noExtensionNoShebang: codeAfter(write('LICENSE', 'text\n')),
      shell: codeAfter(write('run.sh', 'echo 1\n')),
      unreadDirectory: codeAfter(write('dist/b.ts', 'export {};\n')),
    }).toEqual({
      deletedShellWithoutExtension: 2,
      docs: 0,
      exclusions: 2,
      noExtensionNoShebang: 0,
      shell: 2,
      unreadDirectory: 0,
    });

    codeAfter(write('docs/note.md', '# note\n'));
    expect(execute(root, ['--staged']).stderr).toBe(
      'value-sets: not checked: the typescript package could not be loaded from this project; this commit changes no file the check reads\n'
    );
    // Without --staged the same tree still cannot be checked.
    expect(execute(root).code).toBe(2);
  });
});
