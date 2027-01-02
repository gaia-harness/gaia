/**
 * gaia CLI entrypoint (adopter binary).
 *
 * Top-level subcommand router. Maintainer-only commands live in
 * `index.maintainer.ts` and bundle to a separate binary (`gaia-maintainer`)
 * excluded from the adopter tarball by `.gaia/release-exclude`. The adopter binary must not import any
 * maintainer-only handler, so esbuild tree-shakes their code out of this
 * bundle by construction.
 */

import {run as runAudit} from './audit/index.js';
import {run as runCodifyLedger} from './codify/ledger.js';
import {run as runCodifyTally} from './codify/tally.js';
import {run as runFitness} from './fitness/index.js';
import {run as runInit} from './init/index.js';
import {run as runLabels} from './labels/index.js';
import {run as runMigrateCsf4} from './migrate-csf4/index.js';
import {run as runPackages} from './packages/index.js';
import {run as runPing} from './ping/index.js';
import {run as runReactPerf} from './react-perf/index.js';
import {run as runResidueCursor} from './residue/cursor-cmd.js';
import {run as runResidueRecord} from './residue/record-cmd.js';
import {run as runResidueTally} from './residue/tally.js';
import {run as runSandbox} from './sandbox/index.js';
import {run as runScaffold} from './scaffold/index.js';
import {run as runFindingClass} from './schemas/finding-class-command.js';
import {run as runSetup} from './setup/index.js';
import {run as runUpdateDeps} from './update-deps/index.js';
import {run as runUpdate} from './update/index.js';
import {createSubcommandRouter, runWhenInvokedDirectly} from './util/router.js';
import type {SubcommandHandler} from './util/router.js';
import {run as runValueSets} from './value-sets/index.js';
import {run as runWiki} from './wiki/index.js';

const HELP_TEXT = `Usage: gaia <subcommand> [args]

  audit run --pr <n> [--root <abs worktree>] [--base <branch>] [--specialist] [--wording] [--after-stop] [--progress] [--keep-temp]
  audit gate-paths < <changed paths>
  audit specialist-question --pr <n> [--root <abs worktree>] [--answer yes|no]
  audit runs --pr <n> [--root <abs worktree>]
  audit exempt --root <abs worktree> --base <commit> --head <commit>
  scaffold component|hook|route|service
  react-perf reduce <raw.json> [--frame-budget-ms N]
  wiki state|commit-classify|state-init|state-bump|page-index|orphans|near-collisions|dead-paths|frontmatter|empty-sections|broken-links|chain
  fitness check|rules|inventory|builtins|apply|render-card [--cols N]
  labels sync
  migrate-csf4 [--update-merge] [--json]
  packages sync-settings [--check]
  codify-ledger list|record|lapsed|snapshot
  codify-tally
  finding-class [--filing] <class>
  update merge-package|merge-workspace|lockfile-command|merge-region|regen-regions|crossing
  update-deps run|decline|global-tools|advisories|advisory-landed|dismiss-alert|write-security-cache|check-security-override
  init strip-branding|configure-i18n|configure-data-layer|rename|wire-statusline|write-project-config|finalize|resume
  setup status|mark-step|finalize|bootstrap-env|detect-remote|warn-existing-tools|check-admin|enable-delete-branch|write-isolation-policy|configure-dependabot-alerts|write-sandbox-recommendation|write-merge-approval|write-project-mode|record|drift|runs-on-pull-request
  sandbox detect|apply|record|status
  ping --event <init|setup|update> [--field value ...]
  residue-tally [--count-only] [--exclude-token T ...]
  residue-cursor advance --token T|clear
  residue-record --disposition dismissed|kept|suppressed --token T [--token T ...] --reason-file F
  value-sets [--candidates] [--config <path> | --policy-from <dir> | --staged]
`;

const SUBCOMMAND_HANDLERS: Readonly<
  Partial<Record<string, SubcommandHandler>>
> = {
  audit: runAudit,
  'codify-ledger': runCodifyLedger,
  'codify-tally': runCodifyTally,
  'finding-class': runFindingClass,
  fitness: runFitness,
  init: runInit,
  labels: runLabels,
  'migrate-csf4': runMigrateCsf4,
  packages: runPackages,
  ping: runPing,
  'react-perf': runReactPerf,
  'residue-cursor': runResidueCursor,
  'residue-record': runResidueRecord,
  'residue-tally': runResidueTally,
  sandbox: runSandbox,
  scaffold: runScaffold,
  setup: runSetup,
  update: runUpdate,
  'update-deps': runUpdateDeps,
  'value-sets': runValueSets,
  wiki: runWiki,
};

export const run = createSubcommandRouter({
  handlers: SUBCOMMAND_HANDLERS,
  helpText: HELP_TEXT,
});

await runWhenInvokedDirectly(import.meta.url, run);
