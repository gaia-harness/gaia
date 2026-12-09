/**
 * Whether the specialist audit is offered after the default one: a changed
 * path in the adopter's signal file or in the audit's own machinery, a
 * Critical or Major the default audit did not fix or refute, or any security
 * finding. The signal file is read from the
 * merge-base copy, so a branch cannot switch off its own offer, and an edit
 * to it takes effect only once it merges.
 */
import picomatch from 'picomatch';
import {z} from 'zod';
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {Effects} from './effects.js';
import {trustedMachineryPaths} from './machinery.js';
import type {Finding, FlowContext} from './state.js';
import {isCriticalOrMajor} from './state.js';
import {git} from './step-helpers.js';

export const SIGNAL_FILE = '.gaia/audit/specialist-audit-signal.json';

// The signal file's name before the rename. A branch whose merge base predates
// it has only this copy there, and reading nothing would silently drop every
// configured path from the offer.
const PREVIOUS_SIGNAL_FILE = '.gaia/audit/full-audit-signal.json';

// `maintainerPaths` names the audit's own source, which only GAIA's repo has;
// the release strips the key from the shipped file.
const signalFileSchema = z.object({
  maintainerPaths: z.array(z.string().min(1)).optional(),
  paths: z.array(z.string().min(1)),
  schema: z.literal(1),
});

/**
 * The audit's own machinery: a change to it fires the offer whatever the
 * signal file says. The file itself is machinery, under either name while
 * the previous-name fallback exists: a branch that edits it is offered the
 * specialist audit.
 */
const isMachinery = (file: string): boolean =>
  file === '.gaia/autonomy-protected-paths.json' ||
  file === SIGNAL_FILE ||
  file === PREVIOUS_SIGNAL_FILE ||
  trustedMachineryPaths.some(
    (trusted) => file === trusted || file.startsWith(`${trusted}/`)
  );

// Enough named paths for a human to judge the offer; the rest are counted.
const MAXIMUM_NAMED_PATHS = 3;

/**
 * The offer and why: `reasons` for the terminal line, the counts for the
 * comment's opening and its run marker.
 */
export type SpecialistAuditSignal = {
  findingCounts: {critical: number; major: number; security: number};
  /** Every changed path that fired; undefined when the diff was unreadable. */
  firedPaths: string[] | undefined;
  isFired: boolean;
  reasons: string[];
};

type SignalGlobs = {globs: string[]; ok: true} | {message: string; ok: false};

const invalidSignal = (file: string, detail: string): SignalGlobs => ({
  message: `${file} at the merge base is not a valid signal file (${detail}); fix it on the base branch, or run the specialist audit with --specialist, which does not read it`,
  ok: false,
});

/** The signal file's globs at the merge base: none when it is absent there. */
const readSignalGlobs = (
  effects: Effects,
  machineryRoot: string
): SignalGlobs => {
  const current = effects.readFile(path.join(machineryRoot, SIGNAL_FILE));
  const file = current === undefined ? PREVIOUS_SIGNAL_FILE : SIGNAL_FILE;
  const text =
    current ?? effects.readFile(path.join(machineryRoot, PREVIOUS_SIGNAL_FILE));

  if (text === undefined) return {globs: [], ok: true};

  let json: unknown;

  try {
    json = JSON.parse(text);
  } catch (error) {
    return invalidSignal(
      file,
      error instanceof Error ? error.message : 'bad JSON'
    );
  }

  const parsed = signalFileSchema.safeParse(json);

  if (!parsed.success) {
    return invalidSignal(file, parsed.error.issues[0]?.message ?? 'bad schema');
  }

  return {
    globs: [...parsed.data.paths, ...(parsed.data.maintainerPaths ?? [])],
    ok: true,
  };
};

/**
 * The refusal sentence for a malformed signal file at the merge base, or
 * undefined when it is valid or absent. The preflight asks it before any
 * model call is paid for.
 */
export const signalFileProblem = (
  effects: Effects,
  machineryRoot: string
): string | undefined => {
  const result = readSignalGlobs(effects, machineryRoot);

  return result.ok ? undefined : result.message;
};

const configuredGlobs = (context: FlowContext): string[] => {
  const result = readSignalGlobs(context.effects, context.machineryRoot);

  if (!result.ok) throw new Error(result.message);

  return result.globs;
};

const firedPathsOf = (context: FlowContext): string[] | undefined => {
  const diff = git(
    context,
    ...gitZArgs('diff', [
      '--name-only',
      '--no-renames',
      `${context.base}...HEAD`,
    ])
  );

  if (diff.exitCode !== 0) return undefined;

  const globs = configuredGlobs(context);
  const configured =
    globs.length === 0 ? () => false : picomatch(globs, {dot: true});

  return splitZStream(diff.stdout).filter(
    (file) => configured(file) || isMachinery(file)
  );
};

const pathReasons = (fired: readonly string[] | undefined): string[] => {
  if (fired === undefined) return ['the changed paths could not be read'];

  const named = fired
    .slice(0, MAXIMUM_NAMED_PATHS)
    .map((file) => `${file} changed`);
  const more = fired.length - named.length;

  return more > 0 ? [...named, `${more} more signal paths changed`] : named;
};

// A Critical or Major the fix pass settled does not fire. A protected or
// recorded one is a leftover nobody repaired, so it counts as still open.
const resolvedOutcomes: ReadonlySet<Finding['outcome']> = new Set([
  'fixed',
  'refuted',
]);

const isUnresolvedSevere = (finding: Finding): boolean =>
  !finding.isSecurity &&
  isCriticalOrMajor(finding) &&
  !resolvedOutcomes.has(finding.outcome);

const findingReasons = (
  unresolved: readonly Finding[],
  findings: readonly Finding[]
): string[] => {
  const severe = unresolved.map(
    (finding) =>
      `the review left a ${finding.severity} unfixed (${finding.outcome}): ${finding.id}`
  );
  const security = findings.filter((finding) => finding.isSecurity).length;

  // A security finding's detail stays in the local record.
  return security > 0 ?
      [
        ...severe,
        `the review raised ${security} security finding${security === 1 ? '' : 's'}`,
      ]
    : severe;
};

const countWhere = (
  findings: readonly Finding[],
  keep: (finding: Finding) => boolean
): number => findings.filter(keep).length;

/** Decides the offer from the branch's changed paths and the default review's findings. */
export const specialistAuditSignal = (
  context: FlowContext,
  findings: readonly Finding[]
): SpecialistAuditSignal => {
  const firedPaths = firedPathsOf(context);
  const unresolved = findings.filter(isUnresolvedSevere);
  const reasons = [
    ...pathReasons(firedPaths),
    ...findingReasons(unresolved, findings),
  ];

  return {
    findingCounts: {
      critical: countWhere(
        unresolved,
        (finding) => finding.severity === 'Critical'
      ),
      major: countWhere(unresolved, (finding) => finding.severity === 'Major'),
      security: countWhere(findings, (finding) => finding.isSecurity),
    },
    firedPaths,
    isFired: reasons.length > 0,
    reasons,
  };
};
