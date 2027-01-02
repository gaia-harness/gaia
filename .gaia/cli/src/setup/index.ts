/**
 * The `gaia setup` namespace, the CLI primitives the `/setup-gaia` slash
 * command shells out to. It records per-machine
 * progress in `.gaia/local/setup-state.json` (`status`, `mark-step`,
 * `finalize`) and seeds the app `.env` (`bootstrap-env`). The remote-integration and repository-policy verbs cover
 * remote detection, admin probe, branch setting, Dependabot alert settings and
 * the isolation policy writer.
 */
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {lookupOwn} from '../util/argv.js';
import {run as runBootstrapEnv} from './bootstrap-env.js';
import {run as runCheckAdmin} from './check-admin.js';
import {run as runConfigureDependabotAlerts} from './configure-dependabot-alerts.js';
import {run as runDetectRemote} from './detect-remote.js';
import {run as runDrift} from './drift.js';
import {run as runEnableDeleteBranch} from './enable-delete-branch.js';
import {run as runFinalize} from './finalize.js';
import {run as runMarkStep} from './mark-step.js';
import {run as runRecord} from './record.js';
import {run as runRunsOnPullRequest} from './runs-on-pull-request.js';
import {run as runStatus} from './status.js';
import {run as runWarnExistingTools} from './warn-existing-tools.js';
import {run as runWriteIsolationPolicy} from './write-isolation-policy.js';
import {run as runWriteMergeApproval} from './write-merge-approval.js';
import {run as runWriteProjectMode} from './write-project-mode.js';
import {run as runWriteSandboxRecommendation} from './write-sandbox-recommendation.js';

const HELP_TEXT = `Usage: gaia setup <subcommand> [args]

  status [--json]            Print whether per-machine setup is complete.
  mark-step <step>           Record a setup step as complete.
  finalize [--force]         Mark setup as complete (refuses if steps pending).
  bootstrap-env              Copy .env.example to .env if .env is absent.
  detect-remote [--json]                   Read git remote get-url origin.
  warn-existing-tools [--json]             Detect Dependabot / Renovate configs.
  check-admin --owner <o> --repo <r> [--json]
                                           Probe repo admin permission via gh.
  enable-delete-branch --owner <o> --repo <r>
                                           PATCH delete_branch_on_merge=true.
  write-isolation-policy <policy>          Set the team's git isolation policy in .gaia/project.json.
  write-sandbox-recommendation <true|false>
                                           Set the team's sandbox recommendation in .gaia/project.json.
  write-project-mode <solo|team>           Set whether one person or a team works on the project in .gaia/project.json.
  write-merge-approval <true|false>        Turn the approval before each merge on or off in .gaia/project.json.
  record <id> <applied|declined|not-applicable>
                                           Record a setup decision for a listed feature.
  drift [--json] [--features <path>]       List setup features with no recorded decision.
  runs-on-pull-request --base <branch>     Say whether the workflow on stdin runs for a pull request into a branch.
  configure-dependabot-alerts --owner <o> --repo <r> [--json]
                                           Turn Dependabot alerts on and automated security fixes off, then verify both, via gh.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

type SubcommandHandler = (args: readonly string[]) => number | Promise<number>;

const SUBCOMMAND_HANDLERS: Readonly<
  Partial<Record<string, SubcommandHandler>>
> = {
  'bootstrap-env': runBootstrapEnv,
  'check-admin': runCheckAdmin,
  'configure-dependabot-alerts': runConfigureDependabotAlerts,
  'detect-remote': runDetectRemote,
  drift: runDrift,
  'enable-delete-branch': runEnableDeleteBranch,
  finalize: runFinalize,
  'mark-step': runMarkStep,
  record: runRecord,
  'runs-on-pull-request': runRunsOnPullRequest,
  status: runStatus,
  'warn-existing-tools': runWarnExistingTools,
  'write-isolation-policy': runWriteIsolationPolicy,
  'write-merge-approval': runWriteMergeApproval,
  'write-project-mode': runWriteProjectMode,
  'write-sandbox-recommendation': runWriteSandboxRecommendation,
};

export const run = async (argv: readonly string[]): Promise<number> => {
  const subcommand = argv[0];
  const rest = argv.slice(1);

  if (subcommand === undefined || HELP_TOKENS.has(subcommand)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const handler = lookupOwn(SUBCOMMAND_HANDLERS, subcommand);

  if (handler !== undefined) {
    const result = await handler(rest);

    return typeof result === 'number' ? result : EXIT_CODES.OK;
  }

  structuredError({
    code: 'unknown_subcommand',
    message: `unknown setup subcommand: ${subcommand}`,
    subcommand: `setup ${subcommand}`,
  });

  return EXIT_CODES.UNKNOWN_SUBCOMMAND;
};
