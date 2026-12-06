/**
 * Whether the full audit is offered after the slim one: a changed path in the
 * adopter's signal file or in the audit's own machinery, or a Critical, Major
 * or security finding in the slim review. The signal file is read from the
 * merge-base copy, so a branch cannot switch off its own offer, and an edit
 * to it takes effect only once it merges.
 */
import picomatch from 'picomatch';
import {z} from 'zod';
import path from 'node:path';
import {trustedMachineryPaths} from './machinery.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor} from './state.js';
import {git, lines} from './step-helpers.js';

export const SIGNAL_FILE = '.gaia/audit/full-audit-signal.json';

// `maintainerPaths` names the audit's own source, which only GAIA's repo has;
// the release strips the key, so the shipped bundle and file never name it.
const signalFileSchema = z.object({
  maintainerPaths: z.array(z.string().min(1)).optional(),
  paths: z.array(z.string().min(1)),
  schema: z.literal(1),
});

/**
 * The audit's own machinery: a change to it fires the offer whatever the
 * signal file says. The file itself is machinery: a branch that edits it is
 * offered the full audit.
 */
const isMachinery = (file: string): boolean =>
  file === '.gaia/autonomy-protected-paths.json' ||
  file === SIGNAL_FILE ||
  trustedMachineryPaths.some(
    (trusted) => file === trusted || file.startsWith(`${trusted}/`)
  );

// Enough named paths for a human to judge the offer; the rest are counted.
const MAXIMUM_NAMED_PATHS = 3;

export type FullAuditSignal = {isFired: boolean; reasons: string[]};

/** The signal file's globs at the merge base: none when it is absent there. */
const configuredGlobs = (context: FlowContext): string[] => {
  const text = context.effects.readFile(
    path.join(context.machineryRoot, SIGNAL_FILE)
  );

  if (text === undefined) return [];

  const invalid = new Error(
    `${SIGNAL_FILE} at the merge base is not a valid signal file`
  );
  let json: unknown;

  try {
    json = JSON.parse(text);
  } catch {
    throw invalid;
  }

  const parsed = signalFileSchema.safeParse(json);

  if (!parsed.success) throw invalid;

  return [...parsed.data.paths, ...(parsed.data.maintainerPaths ?? [])];
};

const pathReasons = (context: FlowContext): string[] => {
  const diff = git(
    context,
    'diff',
    '--name-only',
    '--no-renames',
    `${context.base}...HEAD`
  );

  if (diff.exitCode !== 0) return ['the changed paths could not be read'];

  const globs = configuredGlobs(context);
  const configured =
    globs.length === 0 ? () => false : picomatch(globs, {dot: true});
  const fired = lines(diff.stdout).filter(
    (file) => configured(file) || isMachinery(file)
  );
  const named = fired
    .slice(0, MAXIMUM_NAMED_PATHS)
    .map((file) => `${file} changed`);
  const more = fired.length - named.length;

  return more > 0 ? [...named, `${more} more signal paths changed`] : named;
};

const findingReasons = (findings: readonly Finding[]): string[] => {
  const severe = findings
    .filter((finding) => !finding.isSecurity && isCriticalOrMajor(finding))
    .map(
      (finding) => `the slim review raised a ${finding.severity}: ${finding.id}`
    );
  const security = findings.filter((finding) => finding.isSecurity).length;

  // A security finding's detail stays in the local record.
  return security > 0 ?
      [
        ...severe,
        `the slim review raised ${security} security finding${security === 1 ? '' : 's'}`,
      ]
    : severe;
};

/** Decides the offer from the branch's changed paths and the slim review's findings. */
export const fullAuditSignal = (
  context: FlowContext,
  findings: readonly Finding[]
): FullAuditSignal => {
  const reasons = [...pathReasons(context), ...findingReasons(findings)];

  return {isFired: reasons.length > 0, reasons};
};
