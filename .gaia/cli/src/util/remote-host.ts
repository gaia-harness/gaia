/**
 * The host an origin remote really points at, for a caller that compares it
 * with github.com. An SSH alias (`git@github-work:owner/repo`) names an entry
 * in the user's ssh config, so only ssh can say that it means GitHub.
 */
import {execFileSync} from 'node:child_process';
import type {ParsedRemote} from './parse-remote-url.js';

export const GITHUB_HOST = 'github.com';

// The second is GitHub's SSH service on port 443.
const GITHUB_SSH_HOSTS = new Set([GITHUB_HOST, 'ssh.github.com']);

const SSH_LOOKUP_TIMEOUT_MS = 2000;

const HTTP_URL_RE = /^https?:/iu;
const PORT_RE = /:\d+$/u;
const HOSTNAME_LINE_RE = /^hostname (\S+)$/mu;

const isGithubSshHost = (host: string): boolean =>
  GITHUB_SSH_HOSTS.has(host.toLowerCase());

/**
 * The hostname ssh would connect to for `host`, read from ssh's own config
 * dump with no connection made. `null` when ssh is missing, fails or times out.
 */
const lookUpSshHostname = (host: string): null | string => {
  // ssh would read it as an option.
  if (host.startsWith('-')) return null;

  try {
    const config = execFileSync('ssh', ['-G', '--', host], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: SSH_LOOKUP_TIMEOUT_MS,
    });

    return HOSTNAME_LINE_RE.exec(config)?.[1] ?? null;
  } catch {
    return null;
  }
};

/**
 * `github.com` when `remote` is an SSH remote that reaches GitHub, by name or
 * through an alias; otherwise the host as the URL writes it.
 */
export const resolveRemoteHost = ({
  host,
  url,
}: Pick<ParsedRemote, 'host' | 'url'>): string => {
  if (host === GITHUB_HOST || HTTP_URL_RE.test(url)) return host;

  const bareHost = host.replace(PORT_RE, '');

  if (isGithubSshHost(bareHost)) return GITHUB_HOST;

  const hostname = lookUpSshHostname(bareHost);

  return hostname !== null && isGithubSshHost(hostname) ? GITHUB_HOST : host;
};
