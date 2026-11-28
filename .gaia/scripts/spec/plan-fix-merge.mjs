#!/usr/bin/env node
// The plan review's merge check: runs after the parallel fixers and writes the
// one fixes file the drop check reads. Each fixer edits private copies of its
// batch's files in its own batch folder, so a batch's edits are its own by
// construction and any change to the shared plan folder is out of batch. The
// route mapping and the clusters-file format live in plan-fix-clusters.mjs,
// whose validation and batching this script imports and re-runs.
//
// Usage: node plan-fix-merge.mjs --clusters <plan>/review/clusters.json
//   --findings <plan>/audit --plan <plan> --pre <snapshot dir>
//   --fixes <plan>/audit/fixes.json [--batch <n>=<batch folder>
//   --entries <n>=<entries file>]...
// One --batch and one --entries per batch number the batching yields. An
// entries file is `{"entries": [<fix objects in the drop-check format>]}`,
// plus an optional `unapplied` list of cluster ids, each a cluster of that
// batch (anything else refuses).
// Output: nothing on stdout. Exit: 0 accepted and --fixes written, 1 refused
// (stderr lines prefixed `plan-fix-merge: `, nothing written, an existing
// --fixes removed), 2 usage error or an unreadable input (nothing written).
//
// Fixes file written: every `graph` cluster's findings with route `plan` and
// no edits, every `rejected` cluster's and every `unapplied` cluster's with
// route `rejected` (no planner re-spawn applies an unapplied cluster, so it
// never reads as folded in), in cluster order, then each batch's entries in batch order,
// minus any entry for a finding of an unapplied cluster (the cluster is not
// applied, so it never reads as folded in). A fixer entry must name a finding
// of its own batch and carry route `spec`. Duplicate or missing ids are left
// to the drop check, which refuses them.
//
// Layouts. Snapshot (--pre): README.md, orchestrator-parts.md, ORCHESTRATOR.md,
// KICKOFF.md and the task-*.md files at its top level, `audit/` and
// `review/clusters.json` beneath it, taken after any planner re-spawn and after
// fixes.json is pre-cleared; the same folder is the drop check's --pre. Batch
// folder: the batch's files at its top level, copied from the snapshot before
// dispatch, render outputs excluded.
//
// Honest limit: a fixer's edit to another batch's private copy (a file in a
// sibling batch folder) is not detected: each batch is checked only for the
// files it should hold, so an edited sibling copy is accepted and credited to
// its own batch. The shared-folder comparison covers only the snapshot's own
// layout above (the top-level shared files, `audit/` and
// `review/clusters.json`). Any other write in the plan folder (TEST-STAGE,
// PROGRESS.md, handoffs/, review/correction.json) and any write
// outside it is not seen here. The main thread's `git status --porcelain
// --untracked-files=all` comparison covers only files git does not ignore, and
// the plan folder sits under the gitignored .notebook, so it sees none of the
// plan folder's files. plan-fixer.md's instruction is the only guard there.
// This script never writes to a batch folder or the plan folder except
// --fixes.

import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {
  isEntryPoint,
  readJson,
  UsageError,
} from './drop-check-lib.mjs';
import {
  batchesOf,
  insideReview,
  loadClusterInputs,
  RENDER_OUTPUTS,
} from './plan-fix-clusters.mjs';

const USAGE =
  'usage: plan-fix-merge.mjs --clusters <file> --findings <dir> --plan <dir> --pre <dir> --fixes <findings dir>/fixes.json [--batch <n>=<dir> --entries <n>=<file>]...';
// A looser match of the waiver line whose grammar the header of
// .gaia/scripts/spec/plan-self-check-lib.sh owns.
const WAIVER_LINE = /^\s*- self-check waiver:/;
const SHARED_TOP_LEVEL = /^(?:README\.md|orchestrator-parts\.md|ORCHESTRATOR\.md|KICKOFF\.md|task-.+\.md)$/;
const FIXES_RELATIVE_PATH = 'audit/fixes.json';
const CLUSTERS_RELATIVE_PATH = 'review/clusters.json';

function listFiles(directory, prefix = '') {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, {withFileTypes: true}).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(directory, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

function sharedFileNames(directory) {
  const top = existsSync(directory)
    ? readdirSync(directory, {withFileTypes: true})
        .filter((entry) => !entry.isDirectory() && SHARED_TOP_LEVEL.test(entry.name))
        .map((entry) => entry.name)
    : [];
  const audit = listFiles(join(directory, 'audit'), 'audit/').filter(
    (name) => name !== FIXES_RELATIVE_PATH,
  );
  const clusters = existsSync(join(directory, CLUSTERS_RELATIVE_PATH))
    ? [CLUSTERS_RELATIVE_PATH]
    : [];
  return [...top, ...audit, ...clusters];
}

function sharedFolderRefusals(plan, snapshot) {
  const names = new Set([...sharedFileNames(plan), ...sharedFileNames(snapshot)]);
  const refusals = [];
  for (const name of [...names].sort()) {
    const live = join(plan, name);
    const pre = join(snapshot, name);
    const changed =
      existsSync(live) !== existsSync(pre) ||
      (existsSync(live) && !readFileSync(live).equals(readFileSync(pre)));
    if (changed) {
      refusals.push(
        `${name}: changed in the shared plan folder during the fixer wave; a fixer edits only its batch copies`,
      );
    }
  }
  return refusals;
}

const waiverLines = (path) =>
  existsSync(path)
    ? readFileSync(path, 'utf8').split('\n').filter((line) => WAIVER_LINE.test(line))
    : [];

function batchRefusals({batch, folder, entries, unapplied, snapshot}) {
  const refusals = [];
  const label = `batch ${batch.number}`;
  const clusterIds = new Set(batch.clusters.map((cluster) => cluster.id));
  for (const id of unapplied) {
    if (!clusterIds.has(id)) {
      refusals.push(`${label}: ${id}: unapplied names no cluster of this batch`);
    }
  }
  const ownIds = new Set(batch.clusters.flatMap((cluster) => cluster.findings));
  for (const entry of entries) {
    if (!ownIds.has(entry.finding)) {
      refusals.push(`${label}: ${entry.finding}: not a finding of this batch`);
    }
    if (entry.route !== 'spec') {
      refusals.push(
        `${label}: ${entry.finding}: route ${String(entry.route)}; a fixer entry carries route spec`,
      );
    }
  }
  const expected = batch.files.filter((name) => !RENDER_OUTPUTS.includes(name));
  const present = readdirSync(folder);
  for (const name of present) {
    if (!expected.includes(name)) {
      refusals.push(`${label}: ${name}: not a file of this batch`);
    }
  }
  for (const name of expected) {
    if (!present.includes(name)) {
      refusals.push(`${label}: ${name}: missing from the batch folder`);
    }
  }
  if (
    expected.includes('README.md') &&
    present.includes('README.md') &&
    JSON.stringify(waiverLines(join(folder, 'README.md'))) !==
      JSON.stringify(waiverLines(join(snapshot, 'README.md')))
  ) {
    refusals.push(
      `${label}: README.md: a self-check waiver line changed since the snapshot; only the planner writes one`,
    );
  }
  return refusals;
}

function parseNumbered(value, flag) {
  const match = /^(\d+)=(.+)$/.exec(value);
  if (!match) throw new UsageError(`${flag} takes <n>=<path>`);
  return [Number(match[1]), match[2]];
}

function parseArguments(argv) {
  const flags = {
    '--clusters': 'clusters',
    '--findings': 'findings',
    '--plan': 'plan',
    '--pre': 'pre',
    '--fixes': 'fixes',
  };
  const options = {batches: new Map(), entries: new Map()};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) throw new UsageError(`${flag} needs a value`);
    if (flag === '--batch' || flag === '--entries') {
      const [number, path] = parseNumbered(value, flag);
      const target = flag === '--batch' ? options.batches : options.entries;
      if (target.has(number)) throw new UsageError(`${flag} ${number} given twice`);
      target.set(number, path);
    } else if (flags[flag]) {
      if (options[flags[flag]] !== undefined) {
        throw new UsageError(`${flag} given more than once`);
      }
      options[flags[flag]] = value;
    } else throw new UsageError(`unknown argument ${flag}`);
  }
  for (const required of Object.values(flags)) {
    if (!options[required]) throw new UsageError(`--${required} is required`);
  }
  if (
    basename(options.fixes) !== 'fixes.json' ||
    resolve(dirname(options.fixes)) !== resolve(options.findings)
  ) {
    throw new UsageError('--fixes must be fixes.json inside --findings');
  }
  if (!insideReview(options.plan, options.clusters)) {
    throw new UsageError(`--clusters must be inside ${options.plan}/review/`);
  }
  return options;
}

function readEntries(path) {
  const parsed = readJson(path);
  const entries = parsed?.entries;
  if (
    !Array.isArray(entries) ||
    entries.some((entry) => entry === null || typeof entry !== 'object')
  ) {
    throw new UsageError(`${path} is not {"entries": [<objects>]}`);
  }
  const unapplied = parsed.unapplied ?? [];
  if (
    !Array.isArray(unapplied) ||
    unapplied.some((id) => typeof id !== 'string')
  ) {
    throw new UsageError(`${path} unapplied is not a list of cluster ids`);
  }
  return {entries, unapplied};
}

function requireDirectory(path) {
  if (!existsSync(path) || !statSync(path).isDirectory()) {
    throw new UsageError(`cannot read directory ${path}`);
  }
}

function main(argv) {
  try {
    const options = parseArguments(argv);
    const {clusters, refusals: invalid} = loadClusterInputs({
      clustersPath: options.clusters,
      findingsPath: options.findings,
      plan: options.plan,
    });
    if (invalid.length > 0) {
      rmSync(options.fixes, {force: true});
      for (const reason of invalid) console.error(`plan-fix-merge: ${reason}`);
      return 1;
    }
    const batches = batchesOf(clusters);
    const wanted = batches.map((batch) => batch.number).join(',');
    for (const [name, map] of [['--batch', options.batches], ['--entries', options.entries]]) {
      if ([...map.keys()].sort((a, b) => a - b).join(',') !== wanted) {
        throw new UsageError(`${name} must be given once per batch (${wanted || 'none'})`);
      }
    }
    requireDirectory(options.pre);
    const entriesByBatch = new Map();
    const unappliedByBatch = new Map();
    for (const batch of batches) {
      requireDirectory(options.batches.get(batch.number));
      const read = readEntries(options.entries.get(batch.number));
      entriesByBatch.set(batch.number, read.entries);
      unappliedByBatch.set(batch.number, read.unapplied);
    }
    const refusals = [
      ...batches.flatMap((batch) =>
        batchRefusals({
          batch,
          entries: entriesByBatch.get(batch.number),
          unapplied: unappliedByBatch.get(batch.number),
          folder: options.batches.get(batch.number),
          snapshot: options.pre,
        }),
      ),
      ...sharedFolderRefusals(options.plan, options.pre),
    ];
    if (refusals.length > 0) {
      rmSync(options.fixes, {force: true});
      for (const reason of refusals) console.error(`plan-fix-merge: ${reason}`);
      return 1;
    }
    const routed = {graph: 'plan', rejected: 'rejected'};
    const unapplied = new Set([...unappliedByBatch.values()].flat());
    const unappliedFindings = new Set(
      clusters
        .filter((cluster) => unapplied.has(cluster.id))
        .flatMap((cluster) => cluster.findings),
    );
    const fixes = [
      ...clusters
        .filter((cluster) => routed[cluster.route] || unapplied.has(cluster.id))
        .flatMap((cluster) =>
          cluster.findings.map((finding) => ({
            finding,
            route: unapplied.has(cluster.id) ? 'rejected' : routed[cluster.route],
          })),
        ),
      ...batches.flatMap((batch) =>
        entriesByBatch
          .get(batch.number)
          .filter((entry) => !unappliedFindings.has(entry.finding)),
      ),
    ];
    writeFileSync(options.fixes, `${JSON.stringify({fixes}, null, 2)}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`plan-fix-merge: ${error.message}`);
    console.error(USAGE);
    return 2;
  }
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
