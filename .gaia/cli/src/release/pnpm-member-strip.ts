/**
 * The `pnpm-member-strip` release-scrub transform: removes one workspace
 * member from a staged root `pnpm-workspace.yaml` and `pnpm-lock.yaml` pair,
 * so the shipped pair installs under `pnpm install --frozen-lockfile` on a
 * tree that does not carry that member. pnpm refuses a frozen install whose
 * lockfile names an importer the tree lacks, and `--filter` cannot route
 * around it because the importer check runs before filtering.
 *
 * Hermetic by design: no pnpm call and no network, because regenerating the
 * lockfile with pnpm re-verifies supply-chain policy against registry
 * metadata, which a cold release runner does not have offline.
 *
 * The lockfile is two YAML documents (pnpm's own packageManagerDependencies,
 * then the dependency document). js-yaml's `load` throws on multi-document
 * input and a load/dump round trip rewrites quoting and wrapping, so the
 * documents are split on their `---` lines, parsed only for analysis, and the
 * dependency document is edited by removing whole entry line ranges. Every
 * byte outside the removed ranges passes through unchanged.
 *
 * Pruning rule: drop a snapshot only when it is reachable from the removed
 * importer AND from no remaining importer. "Drop everything unreachable" is
 * wrong: pnpm keeps orphan snapshots in a lockfile it writes, and deleting
 * one breaks byte identity with what pnpm itself would write.
 */
import {FAILSAFE_SCHEMA} from 'js-yaml';
import {
  assertLockfileVersions,
  buildGraph,
  memberOnlyPrune,
  parseDocument,
  planPrune,
  pruneView,
  sortedStrings,
  splitLockfile,
} from './pnpm-lockfile-graph.js';
import {checkPair} from './pnpm-member-strip-check.js';
import {
  readWorkspacePackages,
  removeEntries,
  removeWorkspaceMember,
} from './pnpm-member-strip-edit.js';
import {refuse, toRefused} from './pnpm-member-strip-types.js';
import type {
  PnpmMemberStripInput,
  PnpmMemberStripOutcome,
  PrunePolicy,
  Refused,
  Stripped,
} from './pnpm-member-strip-types.js';

const stripWith = (
  input: PnpmMemberStripInput,
  policy: PrunePolicy
): PnpmMemberStripOutcome => {
  const split = splitLockfile(input.lockfile);

  assertLockfileVersions(split);

  const document = parseDocument(
    split.dependencyDocument,
    'document 2 (dependencies)',
    FAILSAFE_SCHEMA
  );
  const listed = readWorkspacePackages(input.workspace).filter(
    (item) => item === input.member
  );
  const graph = buildGraph(document);
  const hasImporter = graph.importers.has(input.member);

  if (listed.length > 1) {
    refuse('workspace', 'unparseable', `packages lists ${input.member} twice`);
  }

  if (listed.length === 0 && !hasImporter) return {kind: 'noop'};

  if (!hasImporter) {
    refuse(
      'workspace',
      'member-without-importer',
      `packages lists ${input.member} but the lockfile has no importers entry for it`
    );
  }

  if (listed.length === 0) {
    refuse(
      'lockfile',
      'importer-without-member',
      `importers has an entry for ${input.member} but the workspace packages list does not name it`
    );
  }

  const plan = planPrune(graph, policy(pruneView(graph, input.member)));
  const dependencyDocument = removeEntries(
    split.dependencyDocument,
    document,
    new Map([
      ['importers', new Set([input.member])],
      ['packages', plan.packages],
      ['snapshots', plan.snapshots],
    ])
  );

  return {
    kind: 'stripped',
    lockfile: `${split.prefix}${dependencyDocument}`,
    removed: {
      importers: [input.member],
      packages: sortedStrings(plan.packages),
      snapshots: sortedStrings(plan.snapshots),
    },
    workspace: removeWorkspaceMember(input.workspace, input.member),
  };
};

/**
 * The strip under a caller-chosen prune policy, without the self-check. A
 * test seam for proving the golden fixtures reject a wrong policy; release
 * code calls `stripPnpmMember`.
 */
export const stripPnpmMemberUnchecked = (
  input: PnpmMemberStripInput,
  policy: PrunePolicy
): PnpmMemberStripOutcome => {
  try {
    return stripWith(input, policy);
  } catch (error) {
    return toRefused(error);
  }
};

/**
 * Verifies a stripped pair against its input: document 1 untouched, the
 * workspace list minus exactly the member, no member-only key left, and no
 * new dangling reference or packages/snapshots mismatch. Returns the refusal,
 * or null when the pair is consistent.
 */
export const checkStrippedPair = (
  input: PnpmMemberStripInput,
  stripped: Stripped
): null | Refused => {
  try {
    checkPair(input, stripped);

    return null;
  } catch (error) {
    return toRefused(error);
  }
};

/** Removes `member` from a pnpm v9 workspace file and lockfile pair. */
export const stripPnpmMember = (
  input: PnpmMemberStripInput
): PnpmMemberStripOutcome => {
  const outcome = stripPnpmMemberUnchecked(input, memberOnlyPrune);

  if (outcome.kind !== 'stripped') return outcome;

  return checkStrippedPair(input, outcome) ?? outcome;
};
