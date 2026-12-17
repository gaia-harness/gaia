import {FAILSAFE_SCHEMA} from 'js-yaml';
import {
  buildGraph,
  edgeTargets,
  memberOnlyPrune,
  packageBase,
  parseDocument,
  planPrune,
  pruneView,
  sortedStrings,
  splitLockfile,
} from './pnpm-lockfile-graph.js';
import type {DependencyGraph} from './pnpm-lockfile-graph.js';
import {readWorkspacePackages} from './pnpm-member-strip-edit.js';
import {refuse} from './pnpm-member-strip-types.js';
import type {
  PnpmMemberStripInput,
  Stripped,
} from './pnpm-member-strip-types.js';

// Self-check

const parseDependencyDocument = (lockfile: string): DependencyGraph =>
  buildGraph(
    parseDocument(
      splitLockfile(lockfile).dependencyDocument,
      'document 2 (dependencies)',
      FAILSAFE_SCHEMA
    )
  );

const memberOnlyKeys = (
  graph: DependencyGraph,
  member: string
): {packages: Set<string>; snapshots: Set<string>} =>
  graph.importers.has(member) ?
    planPrune(graph, memberOnlyPrune(pruneView(graph, member)))
  : {packages: new Set(), snapshots: new Set()};

/**
 * Keys in `after` that were reachable only from `member` in `before`: the
 * importer itself, its member-only snapshots, and the packages entries those
 * snapshots alone held. Empty means nothing CLI-only survived.
 */
export const findMemberOnlyLeftovers = ({
  after,
  before,
  member,
}: {
  after: string;
  before: string;
  member: string;
}): string[] => {
  const beforeGraph = parseDependencyDocument(before);
  const afterGraph = parseDependencyDocument(after);
  const memberOnly = memberOnlyKeys(beforeGraph, member);

  return sortedStrings([
    ...(afterGraph.importers.has(member) ? [`importers[${member}]`] : []),
    ...[...memberOnly.packages]
      .filter((key) => afterGraph.packageIds.has(key))
      .map((key) => `packages[${key}]`),
    ...[...memberOnly.snapshots]
      .filter((key) => afterGraph.snapshots.has(key))
      .map((key) => `snapshots[${key}]`),
  ]);
};

const danglingReferences = (graph: DependencyGraph): Set<string> => {
  const dangling = new Set<string>();
  const owners: [string, Map<string, string>][] = [
    ...[...graph.importers].map(
      ([key, edges]): [string, Map<string, string>] => [
        `importers.${key}`,
        edges,
      ]
    ),
    ...[...graph.snapshots].map(
      ([key, edges]): [string, Map<string, string>] => [
        `snapshots.${key}`,
        edges,
      ]
    ),
  ];

  for (const [owner, edges] of owners) {
    for (const target of edgeTargets(edges)) {
      if (!graph.snapshots.has(target)) dangling.add(`${owner} -> ${target}`);
    }
  }

  return dangling;
};

const snapshotsWithoutPackage = (graph: DependencyGraph): Set<string> =>
  new Set(
    [...graph.snapshots.keys()].filter(
      (id) => !graph.packageIds.has(packageBase(id))
    )
  );

const packagesWithoutSnapshot = (graph: DependencyGraph): Set<string> => {
  const bases = new Set(
    [...graph.snapshots.keys()].map((id) => packageBase(id))
  );

  return new Set([...graph.packageIds].filter((key) => !bases.has(key)));
};

const newIn = (
  after: ReadonlySet<string>,
  before: ReadonlySet<string>
): string[] => sortedStrings([...after].filter((item) => !before.has(item)));

const integrityProblems = (
  beforeGraph: DependencyGraph,
  afterGraph: DependencyGraph
): string[] => [
  ...newIn(danglingReferences(afterGraph), danglingReferences(beforeGraph)).map(
    (reference) => `dangling reference ${reference}`
  ),
  ...newIn(
    snapshotsWithoutPackage(afterGraph),
    snapshotsWithoutPackage(beforeGraph)
  ).map((id) => `snapshots[${id}] has no packages entry`),
  ...newIn(
    packagesWithoutSnapshot(afterGraph),
    packagesWithoutSnapshot(beforeGraph)
  ).map((key) => `packages[${key}] has no snapshot`),
];

const checkWorkspace = (input: PnpmMemberStripInput, workspace: string) => {
  const expected = readWorkspacePackages(input.workspace).filter(
    (item) => item !== input.member
  );
  const actual = readWorkspacePackages(workspace);

  if (actual.join('\n') !== expected.join('\n')) {
    refuse(
      'workspace',
      'integrity',
      `packages is [${actual.join(', ')}], expected [${expected.join(', ')}]`
    );
  }
};

export const checkPair = (
  input: PnpmMemberStripInput,
  stripped: Stripped
): void => {
  checkWorkspace(input, stripped.workspace);

  if (
    splitLockfile(stripped.lockfile).prefix !==
    splitLockfile(input.lockfile).prefix
  ) {
    refuse(
      'lockfile',
      'integrity',
      'document 1 (packageManagerDependencies) changed'
    );
  }

  const leftovers = findMemberOnlyLeftovers({
    after: stripped.lockfile,
    before: input.lockfile,
    member: input.member,
  });

  if (leftovers.length > 0) {
    refuse('lockfile', 'cli-only-key-survives', leftovers.join(', '));
  }

  const problems = integrityProblems(
    parseDependencyDocument(input.lockfile),
    parseDependencyDocument(stripped.lockfile)
  );

  if (problems.length > 0) refuse('lockfile', 'integrity', problems.join('; '));
};
