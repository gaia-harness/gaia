/** Readers of the advisories verb's inputs: the updates payload, baseline, accepted GHSAs, alerts, and audit. */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {RunContext} from './advisories-types.js';
import type {UpdateOffers} from './advisory-model.js';
import {
  isRecord,
  normalizeAlerts,
  normalizePnpmAudit,
} from './advisory-normalize.js';
import type {AlertRecord, AuditRecord} from './advisory-normalize.js';
import type {AdvisoryReasonToken} from './advisory-reasons.js';
import {
  fetchDependabotAlerts,
  readOriginUrl,
  resolveGithubRepository,
  runPnpmAudit,
} from './advisory-sources.js';
import {readCliWorkspaceMember, readWorkspaceYaml} from './workspace-member.js';

const BASELINE_FILE = '.gaia/local/dep-audit-baseline.json';

const OPEN_STATES: ReadonlySet<string> = new Set(['open']);
const DISMISSED_STATES: ReadonlySet<string> = new Set([
  'auto_dismissed',
  'dismissed',
]);

const ALWAYS_OWNED_MANIFESTS: ReadonlySet<string> = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
]);

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? (value as unknown[]) : [];

const namesOf = (entries: readonly unknown[]): string[] =>
  entries.flatMap((entry) =>
    isRecord(entry) && typeof entry.name === 'string' ? [entry.name] : []
  );

export const readUpdateOffers = (
  filePath: null | string
): null | UpdateOffers => {
  if (filePath === null) return {waveA: new Set(), waveB: new Set()};

  let parsed: unknown;

  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }

  if (
    !isRecord(parsed) ||
    !Array.isArray(parsed.wave_a) ||
    !Array.isArray(parsed.wave_b)
  ) {
    return null;
  }

  return {
    waveA: new Set(namesOf(asArray(parsed.wave_a))),
    waveB: new Set(
      asArray(parsed.wave_b).flatMap((group) =>
        namesOf(asArray(isRecord(group) ? group.packages : undefined))
      )
    ),
  };
};

export const readBaselineIds = (repoRoot: string): ReadonlySet<number> => {
  const ids = new Set<number>();
  let parsed: unknown;

  try {
    parsed = JSON.parse(
      readFileSync(path.join(repoRoot, BASELINE_FILE), 'utf8')
    );
  } catch {
    return ids;
  }

  const acknowledged = isRecord(parsed) ? parsed.acknowledged : undefined;

  for (const entry of Array.isArray(acknowledged) ?
    (acknowledged as unknown[])
  : []) {
    const id = isRecord(entry) ? entry.id : undefined;

    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
      ids.add(id);
    }
  }

  return ids;
};

/**
 * The GHSA ids `auditConfig.ignoreGhsas` in pnpm-workspace.yaml accepts.
 * `pnpm audit` drops them itself; Dependabot never reads the file, so an alert
 * on one is dropped against this set.
 */
export const readAcceptedGhsas = (repoRoot: string): ReadonlySet<string> => {
  const parsed = readWorkspaceYaml(repoRoot);
  const auditConfig = isRecord(parsed) ? parsed.auditConfig : undefined;
  const ignored = isRecord(auditConfig) ? auditConfig.ignoreGhsas : undefined;

  return new Set(
    asArray(ignored).filter((ghsa): ghsa is string => typeof ghsa === 'string')
  );
};

/**
 * Whether /update-deps owns a manifest: the root manifests, a path matching a
 * registered package's `dependencyManifests` globs, or the package manifest of
 * the CLI workspace member when the root workspace lists one. An adopter tree
 * has no such member, so the last rule is inert there.
 */
const ownedManifestPredicate = (
  repoRoot: string,
  patterns: readonly RegExp[]
): ((manifestPath: string) => boolean) => {
  const member = readCliWorkspaceMember(repoRoot);
  // Joined, never spelled whole: the adopter bundle is scanned for the literal
  // path of a release-excluded file.
  const memberManifest =
    member === null ? null : path.posix.join(member, 'package.json');

  return (manifestPath) =>
    ALWAYS_OWNED_MANIFESTS.has(manifestPath) ||
    manifestPath === memberManifest ||
    patterns.some((pattern) => pattern.test(manifestPath));
};

type AlertsOutcome =
  | {dismissedGhsas: string[]; ok: true; open: AlertRecord[]; rejected: number}
  | {ok: false; reason: AdvisoryReasonToken};

export const readAlerts = async (
  context: RunContext
): Promise<AlertsOutcome> => {
  const repository = resolveGithubRepository(
    context.repoRoot,
    context.options.originReader ?? readOriginUrl
  );

  if (!repository.ok) return repository;

  const fetched = await fetchDependabotAlerts({
    cwd: context.repoRoot,
    env: context.env,
    ghRunner: context.options.ghRunner,
    owner: repository.owner,
    repo: repository.repo,
  });

  if (!fetched.ok) return fetched;

  const isOwned = ownedManifestPredicate(
    context.repoRoot,
    context.manifestPatterns
  );
  const open = normalizeAlerts(fetched.open, OPEN_STATES);
  const dismissed = normalizeAlerts(fetched.dismissed, DISMISSED_STATES);
  const ownedOpen = open.records.filter((alert) => isOwned(alert.manifestPath));
  const openGhsas = new Set(ownedOpen.map((alert) => alert.ghsa));
  const distinctDismissed = [
    ...new Set(
      dismissed.records
        .filter((alert) => isOwned(alert.manifestPath))
        .map((alert) => alert.ghsa)
        .filter((ghsa) => !openGhsas.has(ghsa))
    ),
  ];
  const dismissedGhsas = distinctDismissed.toSorted((a, b) =>
    a.localeCompare(b)
  );

  return {
    dismissedGhsas,
    ok: true,
    open: ownedOpen,
    rejected: open.rejectedCount + dismissed.rejectedCount,
  };
};

type AuditOutcome =
  {ok: false} | {ok: true; records: AuditRecord[]; rejected: number};

export const readAudit = (context: RunContext): AuditOutcome => {
  const audit = runPnpmAudit({
    cwd: context.repoRoot,
    pnpmRunner: context.pnpmRunner,
  });

  if (!audit.ok) return audit;

  const normalized = normalizePnpmAudit(audit.report);

  return {
    ok: true,
    records: normalized.records,
    rejected: normalized.rejectedCount,
  };
};
