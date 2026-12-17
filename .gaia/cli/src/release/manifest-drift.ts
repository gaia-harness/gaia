import type {ManifestClass, ManifestShape} from './manifest.js';
import type {RegionDeclaration} from './region-scan.js';

// Check

export type ManifestDrift = {
  drift: readonly {
    actual: ManifestClass;
    expected: ManifestClass;
    file: string;
  }[];
  extra: readonly {actual: ManifestClass; file: string}[];
  missing: readonly {expected: ManifestClass; file: string}[];
  regionDrift: readonly {
    /** One-line description of a mismatched marker pair or regeneration vector. */
    contractDrift?: string;
    /** In the committed declaration, absent from the fresh scan. */
    extra: readonly string[];
    /** In the fresh scan, absent from the committed declaration. */
    missing: readonly string[];
    regionId: string;
  }[];
  versionDrift: undefined | {actual: string; expected: string};
};

// `Record<string, T>` indexing types as `T`, never `undefined`, without
// `noUncheckedIndexedAccess`, but a file present on one side of the diff
// genuinely may be absent on the other, so this local widening keeps that
// runtime possibility honest instead of narrowing a real "missing" case away.
const lookupClass = (
  files: Record<string, ManifestClass>,
  file: string
): ManifestClass | undefined =>
  (files as Record<string, ManifestClass | undefined>)[file];

const computeMissingEntries = (
  expected: ManifestShape,
  actual: ManifestShape
): {expected: ManifestClass; file: string}[] =>
  Object.entries(expected.files)
    .filter(([file]) => lookupClass(actual.files, file) === undefined)
    .map(([file, expectedClass]) => ({expected: expectedClass, file}))
    .toSorted((a, b) => a.file.localeCompare(b.file));

/**
 * The `missing` snapshot the answer gate validates against: every classified
 * path the committed manifest has never acknowledged, as sorted path strings.
 * Shared with `computeDrift` so the gate and the drift report can never
 * disagree about which files are awaiting an answer.
 */
export const computeMissing = (
  expected: ManifestShape,
  actual: ManifestShape
): string[] =>
  computeMissingEntries(expected, actual).map((entry) => entry.file);

const pathSymmetricDiff = (
  actualPaths: readonly string[],
  expectedPaths: readonly string[]
): {extra: string[]; missing: string[]} => {
  const actualSet = new Set(actualPaths);
  const expectedSet = new Set(expectedPaths);

  return {
    extra: actualPaths
      .filter((entry) => !expectedSet.has(entry))
      .toSorted((a, b) => a.localeCompare(b)),
    missing: expectedPaths
      .filter((entry) => !actualSet.has(entry))
      .toSorted((a, b) => a.localeCompare(b)),
  };
};

const argsEqual = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * A declared marker pair and regeneration vector are a stable contract
 * across releases; a changed one must fail loudly rather than migrate
 * silently. Returns `undefined` when every contract field agrees.
 */
const describeContractDrift = (
  actual: RegionDeclaration,
  expected: RegionDeclaration
): string | undefined => {
  const diffs: string[] = [];

  if (actual.startMarker !== expected.startMarker) {
    diffs.push(
      `startMarker: committed ${JSON.stringify(actual.startMarker)} vs expected ${JSON.stringify(expected.startMarker)}`
    );
  }

  if (actual.endMarker !== expected.endMarker) {
    diffs.push(
      `endMarker: committed ${JSON.stringify(actual.endMarker)} vs expected ${JSON.stringify(expected.endMarker)}`
    );
  }

  if (actual.regenerate.interpreter !== expected.regenerate.interpreter) {
    diffs.push(
      `regenerate.interpreter: committed ${JSON.stringify(actual.regenerate.interpreter)} vs expected ${JSON.stringify(expected.regenerate.interpreter)}`
    );
  }

  if (actual.regenerate.operand !== expected.regenerate.operand) {
    diffs.push(
      `regenerate.operand: committed ${JSON.stringify(actual.regenerate.operand)} vs expected ${JSON.stringify(expected.regenerate.operand)}`
    );
  }

  if (!argsEqual(actual.regenerate.args, expected.regenerate.args)) {
    diffs.push(
      `regenerate.args: committed ${JSON.stringify(actual.regenerate.args)} vs expected ${JSON.stringify(expected.regenerate.args)}`
    );
  }

  return diffs.length === 0 ? undefined : diffs.join('; ');
};

/**
 * Region declarations, matched by `id`, over `expected` (a fresh scan) vs
 * `actual` (the committed manifest). A committed manifest with no `regions`
 * key at all is treated as an empty list, so every expected region falls
 * into the id-only-in-expected case below, which is the correct, expected
 * drift report until the manifest is regenerated.
 */
const computeRegionDrift = (
  expectedRegions: readonly RegionDeclaration[],
  actualRegions: readonly RegionDeclaration[]
): ManifestDrift['regionDrift'] => {
  const expectedById = new Map(expectedRegions.map((r) => [r.id, r]));
  const actualById = new Map(actualRegions.map((r) => [r.id, r]));
  const uniqueIds = [
    ...new Set([...expectedById.keys(), ...actualById.keys()]),
  ];
  const ids = uniqueIds.toSorted((a, b) => a.localeCompare(b));

  const drift: ManifestDrift['regionDrift'][number][] = [];

  for (const id of ids) {
    const expected = expectedById.get(id);
    const actual = actualById.get(id);

    if (expected === undefined && actual !== undefined) {
      drift.push({
        extra: actual.paths.toSorted((a, b) => a.localeCompare(b)),
        missing: [],
        regionId: id,
      });
    } else if (actual === undefined && expected !== undefined) {
      drift.push({
        extra: [],
        missing: expected.paths.toSorted((a, b) => a.localeCompare(b)),
        regionId: id,
      });
    } else if (expected !== undefined && actual !== undefined) {
      const {extra, missing} = pathSymmetricDiff(actual.paths, expected.paths);
      const contractDrift = describeContractDrift(actual, expected);

      if (
        extra.length > 0 ||
        missing.length > 0 ||
        contractDrift !== undefined
      ) {
        drift.push({
          ...(contractDrift === undefined ? {} : {contractDrift}),
          extra,
          missing,
          regionId: id,
        });
      }
    }
  }

  return drift;
};

export const computeDrift = (
  expected: ManifestShape,
  actual: ManifestShape
): ManifestDrift => {
  const missing = computeMissingEntries(expected, actual);
  const extra: {actual: ManifestClass; file: string}[] = [];
  const drift: {
    actual: ManifestClass;
    expected: ManifestClass;
    file: string;
  }[] = [];

  for (const [file, expectedClass] of Object.entries(expected.files)) {
    const actualClass = lookupClass(actual.files, file);

    if (actualClass !== undefined && actualClass !== expectedClass) {
      drift.push({actual: actualClass, expected: expectedClass, file});
    }
  }

  for (const [file, actualClass] of Object.entries(actual.files)) {
    if (lookupClass(expected.files, file) === undefined) {
      extra.push({actual: actualClass, file});
    }
  }

  extra.sort((a, b) => a.file.localeCompare(b.file));
  drift.sort((a, b) => a.file.localeCompare(b.file));

  const regionDrift = computeRegionDrift(
    expected.regions ?? [],
    actual.regions ?? []
  );

  const versionDrift =
    expected.version === actual.version ?
      undefined
    : {actual: actual.version, expected: expected.version};

  return {
    drift,
    extra,
    missing,
    regionDrift,
    versionDrift,
  };
};
