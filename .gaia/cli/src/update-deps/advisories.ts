/**
 * `gaia update-deps advisories --emit <path>` handler.
 *
 * Writes the advisories payload that `check-updates.sh` (with
 * `--count-only`) and the /update-deps skill read.
 * Advisory rows come from Dependabot alerts and
 * `pnpm audit`, unioned; the count covers both, since Dependabot's dependency graph can miss the lockfile's
 * transitive packages. Exit 0 whenever a payload was written,
 * `source: "unavailable"` included; callers read the payload, not the exit
 * status, to learn whether a source answered.
 */
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {atomicWriteFileSync} from '../util/atomic-write.js';
import {loadPackages, repoRegExps} from '../util/packages.js';
import {resolveRepoRoot} from '../util/repo-root.js';
import {enrich} from './advisories-enrich.js';
import {
  readAcceptedGhsas,
  readAlerts,
  readAudit,
  readBaselineIds,
  readUpdateOffers,
} from './advisories-read.js';
import type {
  AdvisoriesOptions,
  ParsedArgs,
  RunContext,
} from './advisories-types.js';
import {
  advisoriesFromAudit,
  auditKeysOf,
  joinAuditToAlerts,
} from './advisory-join.js';
import {
  applyBaseline,
  countAdvisories,
  rankAdvisories,
} from './advisory-model.js';
import type {
  AdvisoriesPayload,
  Advisory,
  UpdateOffers,
} from './advisory-model.js';
import {reasonText} from './advisory-reasons.js';
import type {AdvisoryReasonToken} from './advisory-reasons.js';
import {advisoryPnpmRunner} from './advisory-sources.js';

const HELP_TEXT = `Usage: gaia update-deps advisories --emit <path> [--count-only] [--updates <path>]

  Fetch open dependency security advisories (Dependabot alerts and
  \`pnpm audit\`, unioned), keep only validated fields, rank them, and
  write one JSON payload to <path>. The count covers both sources. Exits 0
  whenever the payload was written, including when no source answered
  (source "unavailable").

  --emit <path>      Required. JSON file to write atomically.
  --count-only       Count only: no advisory rows and no registry lookups.
  --updates <path>   An \`update-deps run --emit-updates\` payload, used to
                     offer chain-head bumps as candidates.
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

const SUBCOMMAND = 'update-deps advisories';

type ParseError = {error: string};

const parseArgs = (argv: readonly string[]): ParsedArgs | ParseError => {
  let emit: string | undefined;
  let updates: null | string = null;
  let countOnly = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];

    if (token === '--count-only') {
      countOnly = true;
    } else if (token === '--emit' || token === '--updates') {
      const value = argv[index + 1];

      if (value === undefined || value.length === 0 || value.startsWith('--')) {
        return {error: `${token} requires a path`};
      }

      if (token === '--emit') emit = value;
      else updates = value;
      index += 1;
    } else {
      return {error: `unknown flag: ${String(token)}`};
    }
  }

  if (emit === undefined) return {error: '--emit is required'};

  return {countOnly, emit, updates};
};

const resolveFrom = (cwd: string, target: string): string =>
  path.isAbsolute(target) ? target : path.join(cwd, target);

const buildPayload = async (
  context: RunContext,
  offers: UpdateOffers
): Promise<AdvisoriesPayload> => {
  const {countOnly} = context.args;
  // The alert requests start first so their gh processes run while the
  // synchronous audit blocks. The audit runs in count-only mode too:
  // Dependabot's dependency graph can miss the lockfile's transitive
  // packages, so the count unions its keys.
  const pendingAlerts = readAlerts(context);
  const audit = readAudit(context);
  const alerts = await pendingAlerts;
  const acknowledged = readBaselineIds(context.repoRoot);
  const auditRecords = audit.ok ? audit.records : [];
  const rejectedCount =
    (alerts.ok ? alerts.rejected : 0) + (audit.ok ? audit.rejected : 0);
  const common = {
    auditAvailable: audit.ok,
    auditKeys: auditKeysOf(auditRecords),
    generatedAt: context.now.toISOString(),
    rejectedCount,
    version: 1 as const,
  };

  if (!alerts.ok && !audit.ok) {
    const reasons: AdvisoryReasonToken[] = [alerts.reason, 'pnpm-audit-failed'];

    return {
      ...common,
      advisories: [],
      count: null,
      dismissedGhsas: [],
      reasons,
      reasonText: reasonText(reasons),
      source: 'unavailable',
    };
  }

  const source = alerts.ok ? 'dependabot' : 'pnpm-audit';
  const dismissedGhsas = alerts.ok ? alerts.dismissedGhsas : [];
  const excluded: ReadonlySet<string> = new Set([
    ...readAcceptedGhsas(context.repoRoot),
    ...dismissedGhsas,
  ]);
  const countable = (advisories: readonly Advisory[]): Advisory[] =>
    advisories
      .filter((advisory) => !excluded.has(advisory.key))
      .map((advisory) => applyBaseline(advisory, acknowledged));
  const alertAdvisories = countable(
    alerts.ok ? joinAuditToAlerts(alerts.open, auditRecords) : []
  );
  const auditAdvisories = countable(advisoriesFromAudit(auditRecords));
  // Rows mirror the count's union, so every counted key has a row the
  // security plan can act on.
  const alertKeys = new Set(alertAdvisories.map((advisory) => advisory.key));
  const rows =
    alerts.ok ?
      [
        ...alertAdvisories,
        ...auditAdvisories.filter(
          (advisory) =>
            !advisory.baselineAcknowledged && !alertKeys.has(advisory.key)
        ),
      ]
    : auditAdvisories;
  const reasons: AdvisoryReasonToken[] = alerts.ok ? [] : [alerts.reason];

  return {
    ...common,
    advisories: countOnly ? [] : rankAdvisories(enrich(rows, context, offers)),
    count: countAdvisories(alertAdvisories, auditAdvisories),
    dismissedGhsas,
    reasons,
    reasonText: reasonText(reasons),
    source,
  };
};

const usageError = (message: string): number => {
  structuredError({code: 'invalid_arguments', message, subcommand: SUBCOMMAND});

  return EXIT_CODES.INVALID_ARGUMENTS;
};

const resolveRootOrCwd = (cwd: string): string => {
  try {
    return resolveRepoRoot(cwd);
  } catch {
    return cwd;
  }
};

export const run = async (
  argv: readonly string[],
  options: AdvisoriesOptions = {}
): Promise<number> => {
  if (argv.some((token) => HELP_TOKENS.has(token))) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const args = parseArgs(argv);

  if ('error' in args) return usageError(args.error);

  const cwd = options.cwd ?? process.cwd();
  const offers = readUpdateOffers(
    args.updates === null ? null : resolveFrom(cwd, args.updates)
  );

  if (offers === null) {
    return usageError(`cannot read updates payload: ${String(args.updates)}`);
  }

  const repoRoot = resolveRootOrCwd(cwd);
  // An unreadable registry refuses rather than owning no package manifest,
  // which would drop their alerts from the count without a word.
  const loaded = loadPackages(repoRoot);

  if (!loaded.ok) {
    structuredError({
      code: 'gaia_packages',
      message: loaded.message,
      subcommand: SUBCOMMAND,
    });

    return EXIT_CODES.INVALID_ARGUMENTS;
  }

  const context: RunContext = {
    args,
    cwd,
    env: options.env ?? process.env,
    manifestPatterns: repoRegExps(loaded.packages, 'dependencyManifests'),
    now: (options.now ?? (() => new Date()))(),
    options,
    pnpmRunner: options.pnpmRunner ?? advisoryPnpmRunner,
    repoRoot,
  };
  const payload = await buildPayload(context, offers);
  const outPath = resolveFrom(cwd, args.emit);

  try {
    mkdirSync(path.dirname(outPath), {recursive: true});
    atomicWriteFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  } catch {
    structuredError({
      code: 'emit_unwritable',
      message: `cannot write advisories payload: ${args.emit}`,
      subcommand: SUBCOMMAND,
    });

    return EXIT_CODES.STORAGE_INACCESSIBLE;
  }

  return EXIT_CODES.OK;
};
