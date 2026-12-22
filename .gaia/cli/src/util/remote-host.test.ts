import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {existsSync, readFileSync} from 'node:fs';
import {installFakeSsh} from './fake-ssh-fixture.js';
import type {FakeSsh} from './fake-ssh-fixture.js';
import {parseRemoteUrl} from './parse-remote-url.js';
import {resolveRemoteHost} from './remote-host.js';

const hostOf = (url: string): string => {
  const parsed = parseRemoteUrl(url);

  if (parsed === null) throw new Error(`unparseable remote: ${url}`);

  return resolveRemoteHost(parsed);
};

describe('resolveRemoteHost', () => {
  let ssh: FakeSsh;

  beforeEach(() => {
    ssh = installFakeSsh({
      'git@github-443': 'ssh.github.com',
      'git@github-upper': 'GitHub.com',
      'git@github-work': 'github.com',
      'git@gitlab-work': 'gitlab.com',
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    ssh.cleanup();
  });

  test.each([
    ['an scp-style alias', 'git@github-work:acme/app.git', 'github.com'],
    ['an ssh:// alias', 'ssh://git@github-work/acme/app.git', 'github.com'],
    [
      'an ssh:// alias with a port',
      'ssh://git@github-work:22/acme/app.git',
      'github.com',
    ],
    ['an alias for port 443', 'git@github-443:acme/app.git', 'github.com'],
    [
      'a hostname in another case',
      'git@github-upper:acme/app.git',
      'github.com',
    ],
    [
      'the port 443 host by name',
      'ssh://git@ssh.github.com:443/acme/app.git',
      'github.com',
    ],
    [
      'an alias for another host',
      'git@gitlab-work:acme/app.git',
      'gitlab-work',
    ],
    [
      'another host with a port',
      'ssh://git@git.example.com:2222/acme/app.git',
      'git.example.com:2222',
    ],
    ['a host ssh fails on', 'git@unknown:acme/app.git', 'unknown'],
  ])('%s', (_name, url, expected) => {
    expect(hostOf(url)).toBe(expected);
  });

  test.each([
    ['an https URL', 'https://github-work/acme/app.git', 'github-work'],
    ['github.com itself', 'git@github.com:acme/app.git', 'github.com'],
    ['a host that reads as an option', 'ssh://-oX=y/acme/app.git', '-oX=y'],
  ])('%s is never looked up', (_name, url, expected) => {
    expect(hostOf(url)).toBe(expected);
    expect(existsSync(ssh.callsPath)).toBe(false);
  });

  test.each([
    [
      'the user and the host, without the port',
      'ssh://git@github-work:22/acme/app.git',
      '-G -- git@github-work\n',
    ],
    [
      'the user of an scp-style remote',
      'org-1@github-work:acme/app.git',
      '-G -- org-1@github-work\n',
    ],
    [
      'the bare host when the URL names no user',
      'ssh://github-work/acme/app.git',
      '-G -- github-work\n',
    ],
  ])('asks ssh about %s', (_name, url, expected) => {
    hostOf(url);

    expect(readFileSync(ssh.callsPath, 'utf8')).toBe(expected);
  });

  test('keeps the host when ssh is not installed', () => {
    vi.stubEnv('PATH', '/nonexistent');

    expect(hostOf('git@github-work:acme/app.git')).toBe('github-work');
  });
});
