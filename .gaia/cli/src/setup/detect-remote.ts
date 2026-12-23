/**
 * `gaia setup detect-remote [--json]` handler.
 *
 * Shells `git remote get-url origin` and parses the result via
 * `parseRemoteUrl`. `host` is `github.com` for an SSH alias that reaches GitHub
 * (`resolveRemoteHost`). Returns the four parsed fields on success; returns
 * `{ found: false, ... }` on missing remote.
 *
 * Exits 0 in every branch where the working directory is a git repo;
 * `detect-remote` is a query. Exits non-zero for `not_a_git_repo` and for an unknown flag.
 */
import {execFileSync} from 'node:child_process';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {parseRemoteUrl} from '../util/parse-remote-url.js';
import {resolveRemoteHost} from '../util/remote-host.js';
import {resolveRepoRoot} from '../util/repo-root.js';

const HELP_TEXT = `Usage: gaia setup detect-remote [--json]

  Read \`git remote get-url origin\` and parse it. Returns parsed
  owner/repo/host on success; \`found: false\` on missing remote. An SSH alias
  that ssh resolves to GitHub is reported as host github.com.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

type DetectOutput = {
  found: boolean;
  host: null | string;
  owner: null | string;
  repo: null | string;
  url: null | string;
};

type RunOptions = {
  cwd?: string;
};

const tryGitRemoteUrl = (cwd: string): null | string => {
  try {
    const result = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });

    return result.trim();
  } catch {
    return null;
  }
};

const printHuman = (output: DetectOutput): void => {
  if (!output.found) {
    process.stdout.write('No origin remote configured.\n');

    return;
  }

  process.stdout.write(
    `url: ${String(output.url)}\n` +
      `host: ${String(output.host)}\n` +
      `owner: ${String(output.owner)}\n` +
      `repo: ${String(output.repo)}\n`
  );
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  let json = false;

  for (const token of argv) {
    if (HELP_TOKENS.has(token)) {
      process.stdout.write(HELP_TEXT);

      return EXIT_CODES.OK;
    }

    if (token === '--json') {
      json = true;
    } else {
      structuredError({
        code: 'invalid_arguments',
        message: `unknown flag: ${token}`,
        subcommand: 'setup detect-remote',
      });

      return EXIT_CODES.UNKNOWN_SUBCOMMAND;
    }
  }

  let repoRoot: string;

  try {
    repoRoot = resolveRepoRoot(options.cwd ?? process.cwd());
  } catch {
    structuredError({
      code: 'not_a_git_repo',
      message: 'gaia setup detect-remote must run inside a git repository',
      subcommand: 'setup detect-remote',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const url = tryGitRemoteUrl(repoRoot);

  if (url === null) {
    const output: DetectOutput = {
      found: false,
      host: null,
      owner: null,
      repo: null,
      url: null,
    };

    if (json) {
      process.stdout.write(`${JSON.stringify(output)}\n`);
    } else {
      printHuman(output);
    }

    return EXIT_CODES.OK;
  }

  const parsed = parseRemoteUrl(url);

  const output: DetectOutput =
    parsed === null ?
      {found: false, host: null, owner: null, repo: null, url}
    : {
        found: true,
        host: resolveRemoteHost(parsed),
        owner: parsed.owner,
        repo: parsed.repo,
        url: parsed.url,
      };

  if (json) {
    process.stdout.write(`${JSON.stringify(output)}\n`);
  } else {
    printHuman(output);
  }

  return EXIT_CODES.OK;
};
