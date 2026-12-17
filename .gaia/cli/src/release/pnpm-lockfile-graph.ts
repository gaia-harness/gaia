import type {FAILSAFE_SCHEMA} from 'js-yaml';
import {load} from 'js-yaml';
import {isRecord, messageOf, refuse} from './pnpm-member-strip-types.js';
import type {PrunePolicy, PruneView} from './pnpm-member-strip-types.js';

// The only lockfile format this line-level editor has been proven against.
// A new format fails the release loudly rather than being edited blind.
const SUPPORTED_LOCKFILE_VERSION = '9.0';
const DOCUMENT_START = '---';

export const IMPORTER_DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
] as const;
// subset of .gaia/cli/src/release/pnpm-lockfile-graph.ts#IMPORTER_DEPENDENCY_FIELDS
const SNAPSHOT_DEPENDENCY_FIELDS = [
  'dependencies',
  'optionalDependencies',
] as const;
// An alias value names its real package: `name@version` or
// `@scope/name@version`. A plain version starts with a digit and is handled
// before this test.
const ALIAS_VALUE = /^(?:@[^@/]+\/)?[^@/:]+@/;

// Lockfile documents

export type SplitLockfile = {
  dependencyDocument: string;
  packageManagerDocument: string;
  prefix: string;
};

export const splitLockfile = (lockfile: string): SplitLockfile => {
  const lines = lockfile.split('\n');
  const starts = lines.flatMap((line, index) =>
    line === DOCUMENT_START ? [index] : []
  );
  const [first, second] = starts;

  if (starts.length !== 2 || first !== 0 || second === undefined) {
    return refuse(
      'lockfile',
      'unparseable',
      `expected exactly two YAML documents, each opened by a '${DOCUMENT_START}' line, found ${starts.length}`
    );
  }

  return {
    dependencyDocument: lines.slice(second + 1).join('\n'),
    packageManagerDocument: lines.slice(1, second).join('\n'),
    prefix: `${lines.slice(0, second + 1).join('\n')}\n`,
  };
};

export const parseDocument = (
  text: string,
  label: string,
  schema?: typeof FAILSAFE_SCHEMA
): Record<string, unknown> => {
  let parsed: unknown;

  try {
    parsed = schema === undefined ? load(text) : load(text, {schema});
  } catch (error) {
    return refuse('lockfile', 'unparseable', `${label}: ${messageOf(error)}`);
  }

  return isRecord(parsed) ? parsed : (
      refuse('lockfile', 'unparseable', `${label} is not a YAML mapping`)
    );
};

export const assertLockfileVersions = (split: SplitLockfile): void => {
  const documents = [
    ['document 1 (packageManagerDependencies)', split.packageManagerDocument],
    ['document 2 (dependencies)', split.dependencyDocument],
  ] as const;

  for (const [label, text] of documents) {
    const version = parseDocument(text, label).lockfileVersion;

    if (version !== SUPPORTED_LOCKFILE_VERSION) {
      refuse(
        'lockfile',
        'unknown-lockfile-version',
        `${label} declares lockfileVersion ${JSON.stringify(version)}; only '${SUPPORTED_LOCKFILE_VERSION}' is supported`
      );
    }
  }
};

// Dependency graph

export type DependencyGraph = {
  importers: Map<string, Map<string, string>>;
  packageIds: ReadonlySet<string>;
  snapshots: Map<string, Map<string, string>>;
};

export const sectionOf = (
  document: Record<string, unknown>,
  section: string
): Record<string, unknown> => {
  const value = document[section];

  if (value === undefined || value === null || value === '') return {};

  return isRecord(value) ? value : (
      refuse('lockfile', 'unparseable', `${section} is not a mapping`)
    );
};

type EdgeSource = {
  body: unknown;
  fields: readonly string[];
  owner: string;
  versionOf: (entry: unknown) => unknown;
};

const readEdges = ({
  body,
  fields,
  owner,
  versionOf,
}: EdgeSource): Map<string, string> => {
  const edges = new Map<string, string>();

  if (!isRecord(body)) return edges;

  for (const field of fields) {
    const dependencies = body[field];

    if (isRecord(dependencies)) {
      for (const [name, entry] of Object.entries(dependencies)) {
        const version = versionOf(entry);

        if (typeof version !== 'string' || version.length === 0) {
          refuse(
            'lockfile',
            'unparseable',
            `${owner} ${field}.${name} has no version string`
          );
        }

        edges.set(name, version as string);
      }
    }
  }

  return edges;
};

export const buildGraph = (
  document: Record<string, unknown>
): DependencyGraph => {
  const importers = new Map<string, Map<string, string>>();
  const snapshots = new Map<string, Map<string, string>>();

  for (const [key, body] of Object.entries(sectionOf(document, 'importers'))) {
    importers.set(
      key,
      readEdges({
        body,
        fields: IMPORTER_DEPENDENCY_FIELDS,
        owner: `importers.${key}`,
        versionOf: (entry) => (isRecord(entry) ? entry.version : undefined),
      })
    );
  }

  for (const [key, body] of Object.entries(sectionOf(document, 'snapshots'))) {
    snapshots.set(
      key,
      readEdges({
        body,
        fields: SNAPSHOT_DEPENDENCY_FIELDS,
        owner: `snapshots.${key}`,
        versionOf: (entry) => entry,
      })
    );
  }

  return {
    importers,
    packageIds: new Set(Object.keys(sectionOf(document, 'packages'))),
    snapshots,
  };
};

/**
 * The snapshot id a dependency value points at, or null for a workspace link
 * or local directory, which have no snapshot to follow.
 */
const dependencyTarget = (name: string, value: string): null | string => {
  if (value.startsWith('link:') || value.startsWith('file:')) return null;

  if (/^\d/.test(value)) return `${name}@${value}`;

  return ALIAS_VALUE.test(value) ? value : `${name}@${value}`;
};

export const edgeTargets = (edges: ReadonlyMap<string, string>): string[] =>
  [...edges].flatMap(([name, value]) => {
    const target = dependencyTarget(name, value);

    return target === null ? [] : [target];
  });

/** A snapshot id with every `(...)` peer suffix removed: its packages key. */
export const packageBase = (snapshotId: string): string => {
  const peerStart = snapshotId.indexOf('(', 1);

  return peerStart === -1 ? snapshotId : snapshotId.slice(0, peerStart);
};

const reachFrom = (
  graph: DependencyGraph,
  importerKeys: readonly string[]
): Set<string> => {
  const reached = new Set<string>();
  const pending: {from: string; id: string}[] = importerKeys.flatMap((key) =>
    edgeTargets(graph.importers.get(key) ?? new Map()).map((id) => ({
      from: `importers.${key}`,
      id,
    }))
  );

  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const {from, id} = next;

    if (!reached.has(id)) {
      const edges = graph.snapshots.get(id);

      if (edges === undefined) {
        refuse(
          'lockfile',
          'missing-snapshot',
          `${id} (referenced from ${from}) has no snapshots entry`
        );
      }

      reached.add(id);

      for (const target of edgeTargets(edges as Map<string, string>)) {
        pending.push({from: `snapshots.${id}`, id: target});
      }
    }
  }

  return reached;
};

export const pruneView = (
  graph: DependencyGraph,
  member: string
): PruneView => {
  const rest = [...graph.importers.keys()].filter((key) => key !== member);
  const memberEdges = graph.importers.get(member) ?? new Map();

  return {
    memberDependencyNames: new Set(memberEdges.keys()),
    memberReach: reachFrom(graph, [member]),
    restReach: reachFrom(graph, rest),
    snapshotIds: [...graph.snapshots.keys()],
  };
};

/** The shipped rule: reachable from the member and from no other importer. */
export const memberOnlyPrune: PrunePolicy = ({memberReach, restReach}) =>
  new Set([...memberReach].filter((id) => !restReach.has(id)));

export type PrunePlan = {packages: Set<string>; snapshots: Set<string>};

export const planPrune = (
  graph: DependencyGraph,
  droppedSnapshots: ReadonlySet<string>
): PrunePlan => {
  const survivingBases = new Set(
    [...graph.snapshots.keys()]
      .filter((id) => !droppedSnapshots.has(id))
      .map((id) => packageBase(id))
  );
  const packages = new Set(
    [...droppedSnapshots]
      .map((id) => packageBase(id))
      .filter((base) => graph.packageIds.has(base) && !survivingBases.has(base))
  );

  return {
    packages,
    snapshots: new Set(
      [...droppedSnapshots].filter((id) => graph.snapshots.has(id))
    ),
  };
};

const alphabetical = (left: string, right: string): number =>
  left.localeCompare(right);

export const sortedStrings = (values: Iterable<string>): string[] => {
  const copy: string[] = [...values];

  return copy.toSorted(alphabetical);
};
