/**
 * Pure helper for parsing GitHub remote URLs.
 *
 * Supports the forms below, which `git remote get-url origin` produces in the
 * wild; plain `http://` and an `ssh://` URL without a user are also accepted.
 * Returns `null` for any other shape; callers surface the
 * "no GitHub origin" message themselves.
 *
 * Accepted forms:
 *   git@github.com:owner/repo.git
 *   git@github.com:owner/repo
 *   https://github.com/owner/repo.git
 *   https://github.com/owner/repo
 *   ssh://git@github.com/owner/repo.git
 *
 * Rejection behaviour: any URL with extra path segments (e.g. GitLab
 * subgroups), missing owner/repo, or a non-host-and-path shape parses
 * to `null`. The host field is preserved as-is: a caller that branches on
 * github.com passes the result through `resolveRemoteHost` first.
 */

export type ParsedRemote = {
  host: string;
  owner: string;
  repo: string;
  url: string;
};

const stripGitSuffix = (value: string): string =>
  value.endsWith('.git') ? value.slice(0, -4) : value;

const isValidSegment = (value: string): boolean =>
  value.length > 0 && !value.includes('/');

// SSH "scp-style" form: git@host:owner/repo[.git]
const SCP_SSH_RE = /^([^@]+)@([^:]+):(.+)$/u;

// HTTPS form: https://host/owner/repo[.git]
const HTTPS_RE = /^https?:\/\/([^/]+)\/(.+)$/u;

// SSH protocol form: ssh://git@host/owner/repo[.git]
const SSH_PROTO_RE = /^ssh:\/\/[^/]+\/(.+)$/u;
const SSH_PROTO_HOST_RE = /^ssh:\/\/(?:[^@/]+@)?([^/]+)\//u;

// Strips every trailing slash with a loop rather than `.replace(/\/+$/u, '')`:
// sonarjs/super-linear-regex flags the trailing unbounded quantifier next to
// the `$` anchor, and a normal remote URL has at most one trailing slash
// anyway, so a loop is just as simple and sidesteps the regex entirely.
const stripTrailingSlashes = (value: string): string => {
  let result = value;

  while (result.endsWith('/')) {
    result = result.slice(0, -1);
  }

  return result;
};

const parseTwoSegments = (
  url: string,
  host: string,
  rest: string
): null | ParsedRemote => {
  const trimmedRest = stripTrailingSlashes(stripGitSuffix(rest));
  const segments = trimmedRest.split('/');

  if (segments.length !== 2) return null;

  const [owner, repo] = segments;

  if (owner === undefined || repo === undefined) return null;

  if (!isValidSegment(owner) || !isValidSegment(repo)) {
    return null;
  }

  return {host, owner, repo, url};
};

export const parseRemoteUrl = (url: string): null | ParsedRemote => {
  if (typeof url !== 'string' || url.trim() === '') return null;

  const trimmed = url.trim();

  if (trimmed.startsWith('ssh://')) {
    const hostMatch = SSH_PROTO_HOST_RE.exec(trimmed);
    const restMatch = SSH_PROTO_RE.exec(trimmed);

    if (hostMatch === null || restMatch === null) return null;

    const host = hostMatch[1];
    const rest = restMatch[1];

    if (host === undefined || rest === undefined) return null;

    return parseTwoSegments(trimmed, host, rest);
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const match = HTTPS_RE.exec(trimmed);

    if (match === null) return null;

    const host = match[1];
    const rest = match[2];

    if (host === undefined || rest === undefined) return null;

    return parseTwoSegments(trimmed, host, rest);
  }

  const scpMatch = SCP_SSH_RE.exec(trimmed);

  if (scpMatch !== null) {
    const host = scpMatch[2];
    const rest = scpMatch[3];

    if (host === undefined || rest === undefined) return null;

    return parseTwoSegments(trimmed, host, rest);
  }

  return null;
};
