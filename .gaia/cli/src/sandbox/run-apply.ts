import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import {resolveMainWorktreeRoot} from '../util/main-root.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {mergeSandboxSettings} from './apply.js';
import {CAPABILITIES} from './capability.js';
import type {Capability} from './capability.js';
import {buildFlags, failInvalid, HELP_TOKENS, tokenize} from './flags.js';
import type {FlagSpec, RunOptions} from './flags.js';
import {writeSandboxMarker} from './marker.js';
import {seedSandboxConfig} from './seed.js';

const APPLY_HELP_TEXT = `Usage: gaia sandbox apply --registry <value> --docker-present <true|false>
       [--settings-path <path>] [--capability <ready|needs-deps|unsupported>]

  Deep-merge the seed fragment into --settings-path (default
  .claude/settings.local.json at the root of the checkout the command runs in,
  from any folder inside it; created as {} if absent), verify the path is
  gitignored (warns to stderr if not; never fails on that), then record the
  per-machine marker with outcome 'enabled'. A relative --settings-path is
  read from the current folder. Outside a git repository it writes nothing and
  fails.
`;

const APPLY_FLAG_SPECS: readonly FlagSpec[] = [
  {flag: '--registry', key: 'registry', kind: 'string', required: true},
  {
    flag: '--docker-present',
    key: 'dockerPresent',
    kind: 'boolean',
    required: true,
  },
  {flag: '--settings-path', key: 'settingsPath', kind: 'string'},
  {
    allowed: CAPABILITIES,
    flag: '--capability',
    key: 'capability',
    kind: 'enum',
  },
];

const resolveSettingsPath = (
  cwd: string,
  settingsPathArgument: string | undefined
): string => {
  if (settingsPathArgument === undefined) {
    return path.join(resolveRepoRoot(cwd), '.claude', 'settings.local.json');
  }

  return path.isAbsolute(settingsPathArgument) ? settingsPathArgument : (
      path.join(cwd, settingsPathArgument)
    );
};

const warnIfNotGitignored = (settingsPath: string, cwd: string): void => {
  try {
    execFileSync('git', ['check-ignore', '-q', settingsPath], {
      cwd,
      stdio: 'ignore',
    });
  } catch {
    // `git check-ignore` exits non-zero both when the path is genuinely not
    // ignored and on unexpected git errors; either way this is a warning,
    // not a failure — `apply` must proceed regardless.
    structuredError({
      code: 'settings_not_gitignored',
      message: `${settingsPath} does not appear to be gitignored`,
      subcommand: 'sandbox apply',
    });
  }
};

const readExistingSettings = (
  settingsPath: string
):
  {message: string; ok: false} | {ok: true; value: Record<string, unknown>} => {
  if (!existsSync(settingsPath)) return {ok: true, value: {}};

  try {
    return {
      ok: true,
      value: JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<
        string,
        unknown
      >,
    };
  } catch (error) {
    return {
      message: `failed to parse ${settingsPath}: ${error instanceof Error ? error.message : String(error)}`,
      ok: false,
    };
  }
};

export const runApply = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const [first] = argv;

  if (first !== undefined && HELP_TOKENS.has(first)) {
    process.stdout.write(APPLY_HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const tokens = tokenize(argv);

  if (!tokens.ok) return failInvalid('sandbox apply', tokens.message);

  const built = buildFlags(tokens.provided, APPLY_FLAG_SPECS);

  if (!built.ok) return failInvalid('sandbox apply', built.message);

  const registry = built.value.registry as string;
  const dockerPresent = built.value.dockerPresent as boolean;
  const capability =
    (built.value.capability as Capability | undefined) ?? 'ready';
  const cwd = options.cwd ?? process.cwd();
  let mainRoot: string;
  let settingsPath: string;

  try {
    mainRoot = resolveMainWorktreeRoot(cwd);
    settingsPath = resolveSettingsPath(
      cwd,
      built.value.settingsPath as string | undefined
    );
  } catch (error) {
    structuredError({
      code: 'not_a_git_repo',
      message: `gaia sandbox apply must run inside a git repository: ${error instanceof Error ? error.message : String(error)}`,
      subcommand: 'sandbox apply',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const existing = readExistingSettings(settingsPath);

  if (!existing.ok) return failInvalid('sandbox apply', existing.message);

  const merged = mergeSandboxSettings(
    existing.value,
    seedSandboxConfig({dockerPresent, registry})
  );
  const parent = path.dirname(settingsPath);

  if (!existsSync(parent)) {
    mkdirSync(parent, {mode: 0o755, recursive: true});
  }

  atomicWriteFileSync(settingsPath, `${JSON.stringify(merged, null, 2)}\n`);
  warnIfNotGitignored(settingsPath, cwd);

  const nowDate = (options.now ?? (() => new Date()))();
  writeSandboxMarker(mainRoot, {
    capability,
    outcome: 'enabled',
    resolved_at: nowDate.toISOString(),
    version: 1,
  });

  process.stdout.write(
    `${JSON.stringify({code: 'sandbox_applied', settings_path: settingsPath})}\n`
  );

  return EXIT_CODES.OK;
};
