/** Enrichment of advisories: installed versions, release-age window, parent range, and candidates. */
import semver from 'semver';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import type {RunContext} from './advisories-types.js';
import {projectPackageKeys, versionsFromKeys} from './advisory-lockfile.js';
import {classifyCandidates} from './advisory-model.js';
import type {Advisory, UpdateOffers} from './advisory-model.js';
import {isRecord} from './advisory-normalize.js';
import {isRangeString, toSemverRange} from './advisory-validate.js';
import {fetchVersionTimes, readMinimumReleaseAge} from './run.js';

const readLockfileKeys = (repoRoot: string): readonly string[] => {
  try {
    return projectPackageKeys(
      readFileSync(path.join(repoRoot, 'pnpm-lock.yaml'), 'utf8')
    );
  } catch {
    return [];
  }
};

const isIsoTime = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

const releaseAgeFields = (
  advisory: Advisory,
  context: RunContext,
  minutes: number
): Pick<Advisory, 'insideReleaseAgeWindow' | 'patchEligibleAt'> => {
  const unknownAge = {insideReleaseAgeWindow: false, patchEligibleAt: null};

  if (advisory.firstPatchedVersion === null || minutes <= 0) return unknownAge;

  const times = fetchVersionTimes(
    advisory.package,
    context.repoRoot,
    context.pnpmRunner
  );
  const published = times?.[advisory.firstPatchedVersion];

  if (!isIsoTime(published)) return unknownAge;

  const eligible = new Date(Date.parse(published) + minutes * 60_000);

  return {
    insideReleaseAgeWindow: context.now.getTime() < eligible.getTime(),
    patchEligibleAt: eligible.toISOString(),
  };
};

type DeclaredRangeQuery = {
  packageName: string;
  parent: string;
  parentVersion: string;
};

const lookupDeclaredRange = (
  {packageName, parent, parentVersion}: DeclaredRangeQuery,
  context: RunContext
): null | string => {
  const result = context.pnpmRunner(
    ['view', `${parent}@${parentVersion}`, 'dependencies', '--json'],
    {cwd: context.repoRoot}
  );

  if (result.status !== 0) return null;

  try {
    const parsed: unknown = JSON.parse(result.stdout);
    const range =
      isRecord(parsed) && Object.hasOwn(parsed, packageName) ?
        parsed[packageName]
      : undefined;

    return isRangeString(range) ? range : null;
  } catch {
    return null;
  }
};

const parentRangeFields = (
  advisory: Advisory,
  context: RunContext,
  lockfileKeys: readonly string[]
): Pick<Advisory, 'parentRange' | 'parentRangeAdmitsPatch'> => {
  const unknownRange = {parentRange: null, parentRangeAdmitsPatch: null};
  const chain = advisory.chains.find((candidate) => candidate.length >= 3);
  const parent = chain?.at(-2);
  const parentVersion =
    parent === undefined ? undefined : (
      versionsFromKeys(lockfileKeys, parent).findLast(
        (version) => semver.valid(version) !== null
      )
    );

  if (
    advisory.firstPatchedVersion === null ||
    parent === undefined ||
    parentVersion === undefined
  ) {
    return unknownRange;
  }

  const parentRange = lookupDeclaredRange(
    {packageName: advisory.package, parent, parentVersion},
    context
  );

  if (parentRange === null) return unknownRange;

  return {
    parentRange,
    parentRangeAdmitsPatch: semver.satisfies(
      advisory.firstPatchedVersion,
      toSemverRange(parentRange),
      {includePrerelease: true}
    ),
  };
};

export const enrich = (
  advisories: readonly Advisory[],
  context: RunContext,
  offers: UpdateOffers
): Advisory[] => {
  const lockfileKeys = readLockfileKeys(context.repoRoot);
  const minutes = readMinimumReleaseAge(context.repoRoot);
  const noApplySet: ReadonlySet<string> = new Set();

  return advisories.map((advisory) => {
    const enriched: Advisory = {
      ...advisory,
      installedVersions: versionsFromKeys(lockfileKeys, advisory.package),
      ...releaseAgeFields(advisory, context, minutes),
      ...parentRangeFields(advisory, context, lockfileKeys),
    };

    return {
      ...enriched,
      ...classifyCandidates(enriched, offers, noApplySet),
    };
  });
};
