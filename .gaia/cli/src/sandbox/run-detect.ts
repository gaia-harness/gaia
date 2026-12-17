import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {EXIT_CODES} from '../exit.js';
import {classifyCapability, PLATFORMS, WSL_KINDS} from './capability.js';
import type {
  DetectionInput,
  DetectionResult,
  Platform,
  WslKind,
} from './capability.js';
import {buildFlags, failInvalid, HELP_TOKENS, tokenize} from './flags.js';
import type {FlagSpec} from './flags.js';

/**
 * Real host probes, used by `detect` for whichever flags are omitted. Kept
 * separate from `classifyCapability` (capability.ts) so that function stays
 * pure and directly unit-testable.
 */
const detectRealPlatform = (): Platform => {
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'win32') return 'win32';

  // Any other process.platform (freebsd, sunos, aix, ...) is treated as
  // linux; GAIA only supports these three developer-machine platforms.
  return 'linux';
};

const detectWsl = (): WslKind => {
  if (process.platform !== 'linux') return 'none';

  let procVersion = '';

  try {
    procVersion = readFileSync('/proc/version', 'utf8').toLowerCase();
  } catch {
    procVersion = '';
  }

  const inWsl =
    procVersion.includes('microsoft') ||
    process.env.WSL_DISTRO_NAME !== undefined;

  if (!inWsl) return 'none';

  // WSL2 runs a real Linux kernel built by Microsoft ("microsoft-standard");
  // WSL1's translation-layer kernel string lacks that "-standard" suffix. If
  // /proc/version couldn't be read but WSL_DISTRO_NAME says we ARE in WSL,
  // default to the more conservative 'wsl1' (unsupported) over assuming the
  // capable case.
  return procVersion.includes('microsoft-standard') ? 'wsl2' : 'wsl1';
};

const commandExists = (binary: 'bwrap' | 'socat'): boolean => {
  try {
    execFileSync('/bin/sh', ['-c', `command -v ${binary}`], {
      stdio: 'ignore',
    });

    return true;
  } catch {
    return false;
  }
};

const DETECT_HELP_TEXT = `Usage: gaia sandbox detect [--platform <darwin|linux|win32>]
       [--wsl <none|wsl1|wsl2>] [--has-bwrap <true|false>]
       [--has-socat <true|false>] [--json]

  Classify this machine's sandbox capability. Any omitted flag falls back to
  a real host probe (process.platform; \`command -v bwrap\`/\`socat\`; WSL
  detection via /proc/version or WSL_DISTRO_NAME).
`;

const DETECT_FLAG_SPECS: readonly FlagSpec[] = [
  {allowed: PLATFORMS, flag: '--platform', key: 'platform', kind: 'enum'},
  {allowed: WSL_KINDS, flag: '--wsl', key: 'wsl', kind: 'enum'},
  {flag: '--has-bwrap', key: 'hasBwrap', kind: 'boolean'},
  {flag: '--has-socat', key: 'hasSocat', kind: 'boolean'},
];

const printDetectResult = (result: DetectionResult, json: boolean): void => {
  if (json) {
    process.stdout.write(`${JSON.stringify(result)}\n`);

    return;
  }

  const lines = [
    `capability: ${result.capability}`,
    `reason: ${result.reason}`,
  ];

  if (result.installCommand !== undefined) {
    lines.push(`install: ${result.installCommand}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
};

export const runDetect = (argv: readonly string[]): number => {
  const [first] = argv;

  if (first !== undefined && HELP_TOKENS.has(first)) {
    process.stdout.write(DETECT_HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const tokens = tokenize(argv);

  if (!tokens.ok) return failInvalid('sandbox detect', tokens.message);

  const built = buildFlags(tokens.provided, DETECT_FLAG_SPECS);

  if (!built.ok) return failInvalid('sandbox detect', built.message);

  const input: DetectionInput = {
    hasBwrap:
      (built.value.hasBwrap as boolean | undefined) ?? commandExists('bwrap'),
    hasSocat:
      (built.value.hasSocat as boolean | undefined) ?? commandExists('socat'),
    platform:
      (built.value.platform as Platform | undefined) ?? detectRealPlatform(),
    wsl: (built.value.wsl as undefined | WslKind) ?? detectWsl(),
  };

  printDetectResult(classifyCapability(input), tokens.json);

  return EXIT_CODES.OK;
};
