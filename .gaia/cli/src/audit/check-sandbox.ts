/**
 * Runs the model-written check script in the operating system's sandbox:
 * Seatbelt (`sandbox-exec`) on macOS, bubblewrap (`bwrap`) on Linux and WSL2.
 * Everything is denied but reading the system's tools, the install folder of a
 * tool under the home folder and the one exported tree, and writing to a
 * scratch folder. There is no unsandboxed fallback: with
 * no working sandbox the script gives no clear answer, and the finding parks.
 */
import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {runBoundedAsync} from './bounded-run.js';
import type {FlowContext} from './state.js';
import {makeTempDirectory, succeeded} from './step-helpers.js';

/** What the check script said about one tree; `unclear` is every run that gave no clear answer. */
export const checkAnswers = ['absent', 'present', 'unclear'] as const;

export type CheckAnswer = (typeof checkAnswers)[number];

/** What runs the check script on this machine. */
export type CheckRunner = {
  isWorking: (context: FlowContext) => Promise<boolean>;
  run: RunCheckScript;
};

/**
 * Runs `script` on the tree at `tree` and reads its answer. It leaves the tree
 * as it was: the caller may use it again.
 */
export type RunCheckScript = (
  context: FlowContext,
  paths: {script: string; tree: string}
) => Promise<CheckAnswer>;

/** How long the script may run on one tree. */
export const CHECK_TIMEOUT_SECONDS = 60;

/** What one sandboxed run may touch, as real paths: a Seatbelt rule matches only a resolved path. */
export type SandboxPaths = {
  /** The run's own folder of tool links, first on `PATH`. */
  bin: string;
  /** The only folder the script may write to. */
  scratch: string;
  script: string;
  /** Install folders of tools under the home folder (`toolAccess`). */
  toolFolders?: readonly string[];
  /** Tool programs outside the system folders, each readable as a file. */
  tools: readonly string[];
  tree: string;
};

const TOOLS = ['bash', 'git', 'node'] as const;

const SEATBELT = '/usr/bin/sandbox-exec';

// Homebrew's `etc` and `var` hold services' configuration and data, so its
// folders are named one by one.
const MACOS_READABLE = [
  '/bin',
  '/sbin',
  '/usr/bin',
  '/usr/lib',
  '/usr/libexec',
  '/usr/sbin',
  '/usr/share',
  '/usr/local/bin',
  '/usr/local/Cellar',
  '/usr/local/lib',
  '/usr/local/opt',
  '/opt/homebrew/bin',
  '/opt/homebrew/Cellar',
  '/opt/homebrew/lib',
  '/opt/homebrew/opt',
  '/System',
  '/Library/Developer',
  '/Applications/Xcode.app/Contents',
  '/private/var/db/dyld',
  '/private/var/db/xcode_select_link',
  '/private/var/select',
] as const;

const LINUX_READABLE = [
  '/bin',
  '/etc/alternatives',
  '/etc/ld.so.cache',
  '/lib',
  '/lib64',
  '/sbin',
  '/usr',
] as const;

const SYSTEM_PATH =
  '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';

// A Seatbelt profile string escapes a backslash and a double quote as JSON does.
const subpaths = (folders: readonly string[]): string =>
  folders.map((folder) => `(subpath ${JSON.stringify(folder)})`).join(' ');

const literals = (files: readonly string[]): string =>
  files.map((file) => `(literal ${JSON.stringify(file)})`).join(' ');

/** The Seatbelt profile of one run. A path's metadata is readable everywhere, since resolving any path needs it. */
const seatbeltProfile = ({
  bin,
  scratch,
  script,
  toolFolders = [],
  tools,
  tree,
}: SandboxPaths): string => {
  const readable = subpaths([
    ...MACOS_READABLE,
    ...toolFolders,
    bin,
    scratch,
    tree,
  ]);

  return [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    `(allow process-exec ${readable} ${literals(tools)})`,
    '(allow signal (target same-sandbox))',
    '(allow sysctl-read)',
    '(allow file-read-metadata)',
    `(allow file-read* (literal "/") (subpath "/dev") ${readable} ${literals([script, ...tools])})`,
    `(allow file-write* ${subpaths([scratch])} (literal "/dev/null"))`,
  ].join('\n');
};

/** The bubblewrap arguments of one run. Its own process namespace ends every process left behind. */
const bubblewrapArguments = ({
  bin,
  scratch,
  script,
  toolFolders = [],
  tools,
  tree,
}: SandboxPaths): string[] => [
  '--unshare-all',
  '--die-with-parent',
  '--new-session',
  ...LINUX_READABLE.flatMap((folder) => ['--ro-bind-try', folder, folder]),
  '--proc',
  '/proc',
  '--dev',
  '/dev',
  ...[bin, script, tree, ...toolFolders, ...tools].flatMap((file) => [
    '--ro-bind',
    file,
    file,
  ]),
  '--bind',
  scratch,
  scratch,
  '--chdir',
  scratch,
];

const commandPath = (
  {effects}: Pick<FlowContext, 'effects'>,
  name: string
): string | undefined => {
  const found = effects.run('bash', [
    '-c',
    'type -P -- "$1"',
    'command-path',
    name,
  ]);
  const file = found.stdout.trim();

  if (found.exitCode !== 0 || !path.isAbsolute(file)) return undefined;

  try {
    return realpathSync(file);
  } catch {
    return undefined;
  }
};

/** The sandbox's command line for `platform`, up to the program it runs; undefined when the machine has none. */
export const sandboxCommand = (
  context: Pick<FlowContext, 'effects'>,
  paths: SandboxPaths,
  platform: NodeJS.Platform = process.platform
): string[] | undefined => {
  if (platform === 'darwin') return [SEATBELT, '-p', seatbeltProfile(paths)];
  if (platform !== 'linux') return undefined;

  const bubblewrap = commandPath(context, 'bwrap');

  return bubblewrap === undefined ? undefined : (
      [bubblewrap, ...bubblewrapArguments(paths)]
    );
};

/**
 * The answer in one run of the script: `present` or `absent` only when it
 * exited 0 and printed that word and nothing else.
 */
export const readCheckAnswer = (
  exitCode: number,
  stdout: string
): CheckAnswer => {
  if (exitCode !== 0) return 'unclear';

  const printed = stdout.replace(/\n$/, '');

  return printed === 'present' || printed === 'absent' ? printed : 'unclear';
};

const isUnder = (file: string, folders: readonly string[]): boolean =>
  folders.some((folder) => file.startsWith(`${folder}/`));

/**
 * What the sandbox must open for `program`, a real path, beyond the folders
 * `platform` always reads: the file itself, and under `home` also its install
 * folder, the parent of its `bin`. A `bin` directly in the home folder or in a
 * folder directly in it (`~/.local/bin`), and `~/.local/share`, are shared with
 * other data, so those give the file alone.
 */
export const toolAccess = (
  program: string,
  {home, platform}: {home: string; platform: NodeJS.Platform}
): {folder?: string; tool?: string} => {
  const readable = platform === 'darwin' ? MACOS_READABLE : LINUX_READABLE;

  if (isUnder(program, readable)) return {};

  const binary = path.dirname(program);
  const folder = path.dirname(binary);
  const isOwnFolder =
    path.basename(binary) === 'bin' &&
    isUnder(folder, [home]) &&
    path.dirname(folder) !== home &&
    folder !== path.join(home, '.local/share');

  return isOwnFolder ? {folder, tool: program} : {tool: program};
};

// A home folder that does not resolve holds no tool.
const realHome = (): string => {
  try {
    return realpathSync(homedir());
  } catch {
    return homedir();
  }
};

// The output goes to files the wrapper opens outside the sandbox: a process
// that leaves the script's group would hold a pipe open past the deadline. The
// limits cap each such process's CPU time and the size of each file it writes,
// never the total.
const SANDBOX_WRAPPER = [
  `ulimit -t ${CHECK_TIMEOUT_SECONDS} -f 10240 || exit 1`,
  'cd "$1" || exit 1',
  'exec "${@:4}" >"$2" 2>"$3" </dev/null',
].join('\n');

/** Runs the check script on one tree inside the sandbox; anything but a clean, single-word answer is `unclear`. */
const runCheckInSandbox: RunCheckScript = async (
  context,
  {script, tree}
): Promise<CheckAnswer> => {
  const {effects} = context;
  const folder = realpathSync(
    makeTempDirectory(context, 'one run of the check script')
  );
  const bin = path.join(folder, 'bin');
  const scratch = path.join(folder, 'scratch');
  const stdoutFile = path.join(folder, 'stdout');

  effects.mkdir(bin);
  effects.mkdir(scratch);

  const tools: string[] = [];
  const toolFolders: string[] = [];
  const home = realHome();

  for (const name of TOOLS) {
    // `node` on PATH can be a version manager's shim, which needs files in the
    // home folder.
    const program =
      name === 'node' ?
        realpathSync(process.execPath)
      : commandPath(context, name);

    // The script then fails on the missing tool, which is no clear answer.
    if (program !== undefined) {
      succeeded('ln', effects.run('ln', ['-s', program, path.join(bin, name)]));

      const {folder: installFolder, tool} = toolAccess(program, {
        home,
        platform: process.platform,
      });

      if (tool !== undefined) tools.push(tool);
      if (installFolder !== undefined) toolFolders.push(installFolder);
    }
  }

  const scriptFile = realpathSync(script);
  const treeFolder = realpathSync(tree);
  const sandbox = sandboxCommand(context, {
    bin,
    scratch,
    script: scriptFile,
    toolFolders,
    tools,
    tree: treeFolder,
  });

  if (sandbox === undefined) return 'unclear';

  const result = await runBoundedAsync(context, CHECK_TIMEOUT_SECONDS, [
    'bash',
    '-c',
    SANDBOX_WRAPPER,
    'check-sandbox',
    scratch,
    stdoutFile,
    path.join(folder, 'stderr'),
    // The run's effects set `TMPDIR` on every process they start, so the clean
    // environment is made here.
    'env',
    '-i',
    `PATH=${bin}:${SYSTEM_PATH}`,
    `HOME=${scratch}`,
    `TMPDIR=${scratch}`,
    'LANG=C.UTF-8',
    // git stops on a system configuration file it may not read.
    'GIT_CONFIG_NOSYSTEM=1',
    // A Homebrew node loads its OpenSSL configuration from Homebrew's `etc` at
    // startup, and stops on a file it may not read.
    'OPENSSL_CONF=/dev/null',
    ...sandbox,
    path.join(bin, 'bash'),
    scriptFile,
    treeFolder,
  ]);

  return readCheckAnswer(result.exitCode, effects.readFile(stdoutFile) ?? '');
};

/**
 * Whether the sandbox and the tools the script is promised start here.
 * An installed bubblewrap is not enough: a kernel setting can still refuse it.
 */
const isSandboxWorking: CheckRunner['isWorking'] = async (context) => {
  try {
    const folder = makeTempDirectory(context, 'the sandbox probe');
    const script = path.join(folder, 'check.sh');
    const tree = path.join(folder, 'tree');

    context.effects.mkdir(tree);
    context.effects.writeFile(
      script,
      'git --version >/dev/null && node -e 0 && echo present\n'
    );

    return (await runCheckInSandbox(context, {script, tree})) === 'present';
  } catch {
    return false;
  }
};

export const sandboxRunner: CheckRunner = {
  isWorking: isSandboxWorking,
  run: runCheckInSandbox,
};
