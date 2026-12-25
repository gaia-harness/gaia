/**
 * Opens one fix's session: its folder, dispositions, scratch and the
 * verifier's baseline.
 */
import path from 'node:path';
import {hasBudget} from './fix-attribution.js';
import {writeDispositions} from './fix-dispositions.js';
import {excludeUntracked} from './fix-exclude.js';
import type {FixSession} from './fix-session.js';
import {sha256} from './fix-session.js';
import {readManifestBaseline} from './gate-manifest.js';
import {runBoundedAsync} from './gate.js';
import {isMinorsOnly} from './minor-rubric.js';
import type {Finding, FlowContext} from './state.js';
import {timeStage} from './state.js';
import {gitText, makeTempDirectory} from './step-helpers.js';

const BASELINE_TIMEOUT_SECONDS = 600;

/** The files a fixer may claim a finding's repair on without committing one; none when the claim would not count. */
export type EarlierPathsOf = (finding: Finding) => readonly string[];

export const openSession = async (
  context: FlowContext,
  {
    earlierPathsOf = () => [],
    findings,
    round,
  }: {
    earlierPathsOf?: EarlierPathsOf;
    findings: readonly Finding[];
    round: number;
  }
): Promise<FixSession> => {
  const folder = path.join(context.auditFolder, `fix-${round}`);

  context.effects.mkdir(folder);
  excludeUntracked(context);

  const scratch = makeTempDirectory(context, "the fixer's scratch folder");

  const earlierPaths = new Map(
    findings.map((finding) => [finding, earlierPathsOf(finding)])
  );
  const dispositionsFile = path.join(folder, 'dispositions.json');
  const tree = gitText(context, 'rev-parse', 'HEAD^{tree}');
  const dispositionsSha = writeDispositions(context, dispositionsFile, {
    earlierPaths,
    findings,
    round,
    tree,
  });
  const baselineFile = path.join(folder, 'baseline.json');
  const baseline = await timeStage(context, 'Fix verifier', async () =>
    runBoundedAsync(context, BASELINE_TIMEOUT_SECONDS, [
      'bash',
      path.join(context.machineryRoot, '.gaia/scripts/audit-fix-verify.sh'),
      'baseline',
      '--root',
      context.root,
      '--round',
      String(round),
      '--out',
      baselineFile,
    ])
  );

  if (baseline.exitCode !== 0) {
    const output = (baseline.stdout + baseline.stderr).trim().slice(-300);

    throw new Error(
      `fix ${round} baseline refused (exit ${baseline.exitCode}): ${output}`
    );
  }

  return {
    attempts: 0,
    baselineFile,
    baselineSha: sha256(context.effects.readFile(baselineFile) ?? ''),
    budgeted: new Set(
      findings.filter((finding) => hasBudget(context, finding))
    ),
    context,
    dispositionsFile,
    dispositionsSha,
    earlierPaths,
    fixerPrompt: '',
    fixerSession: undefined,
    folder,
    hasUsedVerifierRetry: false,
    heldOut: [],
    isMinorsOnly: isMinorsOnly(context, findings),
    manifestBaseline:
      context.isMaintainerRepo ?
        await readManifestBaseline(context)
      : undefined,
    // A fixer that claims the earlier fix's repair declares a file that fix may
    // have deleted, and git stages none of a list that holds one.
    removedPaths: new Set(
      [...earlierPaths.values()]
        .flat()
        .filter(
          (file) =>
            context.effects.readFile(path.join(context.root, file)) ===
            undefined
        )
    ),
    repairedSteps: new Set(),
    resultFile: path.join(scratch, 'fixer-result.json'),
    round,
    scratch,
    securityPaths: [],
    verifierScript: path.join(
      folder,
      `verifier-bin-${round}`,
      'audit-fix-verify.sh'
    ),
    writers: new Map(),
  };
};
