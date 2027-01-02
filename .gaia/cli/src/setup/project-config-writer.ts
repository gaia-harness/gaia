/**
 * Builds a `gaia setup write-<key>` command: it writes one key of
 * `.gaia/project.json` (the committed project config) through
 * `updateProjectConfig`, creating the file when absent. A new key needs only
 * its own file with one call, and a line in the router and its help.
 *
 * The command refuses (non-zero), and writes nothing, when the existing file
 * is malformed or the value is not one of `values`: the WRITE boundary rejects
 * what the READ boundary (the permissive schema) tolerates.
 */
import {EXIT_CODES} from '../exit.js';
import type {ProjectConfigStrictShape} from '../schemas/project-config.js';
import {structuredError} from '../stderr.js';
import {lookupOwn} from '../util/argv.js';
import {
  ProjectConfigError,
  updateProjectConfig,
} from '../util/project-config-write.js';
import {resolveRepoRoot} from '../util/repo-root.js';

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

export const BOOLEAN_VALUES = {false: false, true: true} as const;

type RunOptions = {
  cwd?: string;
};

type WriterOptions = {
  key: keyof typeof ProjectConfigStrictShape;
  /** The router's name for the command, such as `write-isolation-policy`. */
  subcommand: string;
  /** Each accepted argument, and the JSON value it stands for. */
  values: Readonly<Record<string, boolean | string>>;
};

export const createProjectConfigWriter = ({
  key,
  subcommand: name,
  values,
}: WriterOptions) => {
  const subcommand = `setup ${name}`;
  const supported = Object.keys(values);
  const helpText = `Usage: gaia ${subcommand} <${supported.join('|')}>

  Write ${key} to .gaia/project.json (committed), merged onto the
  raw parsed config so a key a newer binary wrote survives. Creates the file
  when absent. Refuses if the file is malformed, or if the value is not one
  of: ${supported.join(', ')}.
`;

  return (argv: readonly string[], options: RunOptions = {}): number => {
    const [token, extra] = argv;

    if (token === undefined || HELP_TOKENS.has(token)) {
      process.stdout.write(helpText);

      return token === undefined ?
          EXIT_CODES.UNKNOWN_SUBCOMMAND
        : EXIT_CODES.OK;
    }

    if (extra !== undefined) {
      structuredError({
        code: 'invalid_arguments',
        message: `unexpected argument: ${extra}`,
        subcommand,
      });

      return EXIT_CODES.UNKNOWN_SUBCOMMAND;
    }

    const value = lookupOwn(values, token);

    if (value === undefined) {
      structuredError({
        code: 'invalid_arguments',
        message: `unrecognized value: ${token}. Supported: ${supported.join(', ')}`,
        subcommand,
      });

      return EXIT_CODES.UNKNOWN_SUBCOMMAND;
    }

    let repoRoot: string;

    try {
      repoRoot = resolveRepoRoot(options.cwd ?? process.cwd());
    } catch {
      structuredError({
        code: 'not_a_git_repo',
        message: `gaia ${subcommand} must run inside a git repository`,
        subcommand,
      });

      return EXIT_CODES.UNKNOWN_SUBCOMMAND;
    }

    try {
      updateProjectConfig(repoRoot, {[key]: value});
    } catch (error) {
      if (error instanceof ProjectConfigError && error.kind === 'malformed') {
        structuredError({
          code: 'config_malformed',
          message: error.message,
          subcommand,
        });

        return EXIT_CODES.CONFIG_INVALID;
      }

      structuredError({
        code: 'project_config_write_failed',
        message: error instanceof Error ? error.message : String(error),
        subcommand,
      });

      return EXIT_CODES.STORAGE_INACCESSIBLE;
    }

    process.stdout.write(`${JSON.stringify({[key]: value})}\n`);

    return EXIT_CODES.OK;
  };
};
