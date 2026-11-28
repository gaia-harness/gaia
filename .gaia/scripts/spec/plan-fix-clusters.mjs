#!/usr/bin/env node
// The plan review's cluster check: validates the clusters file against the
// findings files, writes the graph-only correction input for the planner,
// reports whether a re-spawn is owed, and prints the fixer batches. Owner of
// the clusters-file format and the route mapping; plan-fix-merge.mjs, the
// decomposition audit and the plan skill point here instead of restating them.
//
// Usage: node plan-fix-clusters.mjs --clusters <plan>/review/clusters.json
//   --findings <plan>/audit --plan <plan> --correction <plan>/review/correction.json
// All four flags are required, each once.
// Output (exit 0): `respawn\tyes|no` (yes when any cluster is `graph`), then one
// `batch\t<n>\t<cluster ids>\t<files>\t<renders yes|no>` line per batch, comma
// separated lists, `n` from 1. Nothing else on stdout.
// Exit: 0 accepted, 1 refused (one stderr line per refusal, prefixed
// `plan-fix-clusters: `, and the correction file removed so a stale one is never
// used), 2 usage error or an unreadable input (nothing written or removed).
//
// Clusters file, one cluster per distinct fix:
//
//   {"clusters": [{"id": "C1", "findings": ["DP-001", "CG-001"],
//     "route": "graph|local|rejected", "files": ["task-a.md"],
//     "fix": "<the decided fix>"}]}
//
// Every finding of the findings directory (the drop check's own reader) sits in
// exactly one cluster. `files` (plan-folder-relative names) and `fix` (the
// finding's recommendation or the user's revision) are required on a `local`
// cluster and not read on the others. A local cluster may name README.md,
// orchestrator-parts.md and task-<name>.md only: ORCHESTRATOR.md and KICKOFF.md
// are render outputs, added to the batch that holds orchestrator-parts.md.
//
// Route mapping: a `graph` cluster (a change to tasks, phases or phase order)
// has its findings listed in the fixes file with route `plan` and no edits; a
// `rejected` cluster's with route `rejected`; a `local` cluster's come back in
// its fixer's entries file with route `spec`, the fixes-file route for a fix
// folded into the artifact under review. Only the main thread's merge writes
// `plan` and `rejected`.
//
// Batches: local clusters that share any file merge into one batch,
// transitively, so batches never share a file. Batch order follows each batch's
// first cluster in the clusters file; a batch holding orchestrator-parts.md
// appends ORCHESTRATOR.md,KICKOFF.md and reads `renders yes`.

import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {dirname, isAbsolute, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {findingsIn, readText, UsageError} from './drop-check-lib.mjs';

const USAGE =
  'usage: plan-fix-clusters.mjs --clusters <plan>/review/clusters.json --findings <dir> --plan <dir> --correction <plan>/review/correction.json';
const ROUTES = ['graph', 'local', 'rejected'];
export const RENDER_OUTPUTS = ['ORCHESTRATOR.md', 'KICKOFF.md'];
const ALLOWED_NAME = /^(?:README\.md|orchestrator-parts\.md|task-[a-z0-9][a-z0-9-]*\.md)$/;
const ALLOWED_LIST = 'README.md, orchestrator-parts.md, task-<name>.md';

export function isEntryPoint(moduleUrl) {
  try {
    return (
      realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl))
    );
  } catch {
    return false;
  }
}

// Whether `path` sits inside `<plan>/review/` once resolved.
export function insideReview(plan, path) {
  return resolve(path).startsWith(resolve(plan, 'review') + sep);
}

export function readClusters(path) {
  let parsed;
  try {
    parsed = JSON.parse(readText(path));
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`${path} is not valid JSON`);
  }
  if (!Array.isArray(parsed?.clusters)) {
    throw new UsageError(`${path} has no "clusters" array`);
  }
  return parsed.clusters;
}

const isObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function structureProblems(cluster, seenIds) {
  if (!isObject(cluster)) return ['is not an object'];
  const problems = [];
  if (typeof cluster.id !== 'string' || cluster.id === '') {
    problems.push('has no string id');
  } else if (seenIds.has(cluster.id)) {
    problems.push(`id ${cluster.id} is used by an earlier cluster`);
  }
  if (!ROUTES.includes(cluster.route)) {
    problems.push(`route is not one of ${ROUTES.join(', ')}`);
  }
  if (
    !Array.isArray(cluster.findings) ||
    cluster.findings.length === 0 ||
    cluster.findings.some((id) => typeof id !== 'string')
  ) {
    problems.push('findings is not a non-empty array of strings');
  }
  return problems;
}

function fileProblem(name, plan) {
  if (typeof name !== 'string' || name === '' || isAbsolute(name)) {
    return 'outside the plan folder';
  }
  const segments = name.split('/');
  if (segments.includes('..')) {
    return `outside the allowed plan files (${ALLOWED_LIST})`;
  }
  if (segments.length > 1) {
    const entries = readdirSync(plan);
    return entries.includes(segments[0])
      ? `outside the allowed plan files (${ALLOWED_LIST})`
      : 'outside the plan folder';
  }
  if (RENDER_OUTPUTS.includes(name)) {
    return 'a render output; name orchestrator-parts.md, whose batch re-renders it';
  }
  if (!ALLOWED_NAME.test(name)) {
    return `outside the allowed plan files (${ALLOWED_LIST})`;
  }
  let stats;
  try {
    stats = lstatSync(join(plan, name));
  } catch {
    return 'no such file in the plan folder';
  }
  if (stats.isSymbolicLink()) return 'a symlink';
  return stats.isFile() ? undefined : 'no such file in the plan folder';
}

function localProblems(cluster, plan) {
  const problems = [];
  const files = Array.isArray(cluster.files) ? cluster.files : [];
  if (files.length === 0) problems.push('a local cluster names no file');
  if (typeof cluster.fix !== 'string' || cluster.fix.trim() === '') {
    problems.push('a local cluster has no fix text');
  }
  for (const name of new Set(files)) {
    const problem = fileProblem(name, plan);
    if (problem) problems.push(`${String(name)}: ${problem}`);
  }
  return problems;
}

// The refusal reasons (no prefix) for a clusters list against the findings.
export function clusterRefusals({clusters, findings, plan}) {
  const refusals = [];
  const seenIds = new Set();
  const owners = new Map();
  clusters.forEach((cluster, index) => {
    const problems = structureProblems(cluster, seenIds);
    for (const problem of problems) {
      refusals.push(`cluster ${index + 1}: ${problem}`);
    }
    if (!isObject(cluster)) return;
    if (typeof cluster.id === 'string') seenIds.add(cluster.id);
    const label = typeof cluster.id === 'string' ? cluster.id : `cluster ${index + 1}`;
    if (Array.isArray(cluster.findings)) {
      for (const id of cluster.findings) {
        if (typeof id !== 'string') continue;
        owners.set(id, [...(owners.get(id) ?? []), label]);
      }
    }
    if (problems.length === 0 && cluster.route === 'local') {
      for (const problem of localProblems(cluster, plan)) {
        refusals.push(`${label}: ${problem}`);
      }
    }
  });
  const known = new Set(findings.map((finding) => finding.id));
  for (const id of known) {
    if (!owners.has(id)) refusals.push(`${id}: not in any cluster`);
  }
  for (const [id, labels] of owners) {
    if (labels.length > 1) {
      refusals.push(`${id}: in more than one cluster (${labels.join(', ')})`);
    }
    if (!known.has(id)) {
      refusals.push(
        `${id}: unknown finding in cluster ${labels[0]}; no findings file holds it`,
      );
    }
  }
  return refusals;
}

// Local clusters merged into batches that never share a file. Each batch is
// {number, clusters, files, renders}; renders adds the render outputs to files.
export function batchesOf(clusters) {
  const locals = clusters.filter((cluster) => cluster.route === 'local');
  const parent = locals.map((_, index) => index);
  const find = (index) =>
    parent[index] === index ? index : (parent[index] = find(parent[index]));
  const firstUse = new Map();
  locals.forEach((cluster, index) => {
    for (const name of cluster.files) {
      if (firstUse.has(name)) {
        parent[find(index)] = find(firstUse.get(name));
      } else firstUse.set(name, index);
    }
  });
  const groups = new Map();
  locals.forEach((cluster, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), cluster]);
  });
  const ordered = [...groups.values()].sort(
    (a, b) => locals.indexOf(a[0]) - locals.indexOf(b[0]),
  );
  return ordered.map((members, index) => {
    const files = [...new Set(members.flatMap((cluster) => cluster.files))];
    const renders = files.includes('orchestrator-parts.md');
    return {
      clusters: members,
      files: renders ? [...files, ...RENDER_OUTPUTS] : files,
      number: index + 1,
      renders,
    };
  });
}

// Reads and validates both inputs; the refusal reasons come back, never throw.
export function loadClusterInputs({clustersPath, findingsPath, plan}) {
  try {
    readdirSync(plan);
  } catch {
    throw new UsageError(`${plan} is not a directory`);
  }
  const clusters = readClusters(clustersPath);
  const findings = findingsIn(findingsPath);
  return {
    clusters,
    findings,
    refusals: clusterRefusals({clusters, findings, plan}),
  };
}

function parseArguments(argv) {
  const flags = {
    '--clusters': 'clusters',
    '--findings': 'findings',
    '--plan': 'plan',
    '--correction': 'correction',
  };
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flags[flag]) throw new UsageError(`unknown argument ${flag}`);
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (options[flags[flag]] !== undefined) {
      throw new UsageError(`${flag} given more than once`);
    }
    options[flags[flag]] = value;
  }
  for (const required of Object.values(flags)) {
    if (!options[required]) throw new UsageError(`--${required} is required`);
  }
  for (const key of ['clusters', 'correction']) {
    if (!insideReview(options.plan, options[key])) {
      throw new UsageError(`--${key} must be inside ${options.plan}/review/`);
    }
  }
  return options;
}

function main(argv) {
  try {
    const options = parseArguments(argv);
    const {clusters, findings, refusals} = loadClusterInputs({
      clustersPath: options.clusters,
      findingsPath: options.findings,
      plan: options.plan,
    });
    if (refusals.length > 0) {
      rmSync(options.correction, {force: true});
      for (const reason of refusals) {
        console.error(`plan-fix-clusters: ${reason}`);
      }
      return 1;
    }
    const byId = new Map();
    for (const finding of findings) {
      if (!byId.has(finding.id)) byId.set(finding.id, finding);
    }
    const graph = clusters.filter((cluster) => cluster.route === 'graph');
    const correction = graph.flatMap((cluster) =>
      cluster.findings.map((id) => byId.get(id)),
    );
    mkdirSync(dirname(resolve(options.correction)), {recursive: true});
    writeFileSync(
      options.correction,
      `${JSON.stringify({findings: correction}, null, 2)}\n`,
    );
    console.log(`respawn\t${graph.length > 0 ? 'yes' : 'no'}`);
    for (const batch of batchesOf(clusters)) {
      const ids = batch.clusters.map((cluster) => cluster.id).join(',');
      console.log(
        `batch\t${batch.number}\t${ids}\t${batch.files.join(',')}\t${batch.renders ? 'yes' : 'no'}`,
      );
    }
    return 0;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`plan-fix-clusters: ${error.message}`);
    console.error(USAGE);
    return 2;
  }
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
