#!/usr/bin/env node
// Append one worthiness-audit verdict line to the append-only worthiness
// ledger. The worthiness evaluator (.claude/agents/worthiness-evaluator.md)
// judges each emergent-surface test keep/fix/delete; `worthiness-step.sh record`
// is the one invoker, running this writer once per judged test for the shared
// worthiness step.
//
// Invocation:
//   node .gaia/scripts/audit-ledger/append-worthiness.mjs \
//     <repo-relative-test-path> <fullName> <verdict> [artifact] [signal]
//
//   [signal]    picks the test among those that share <fullName>; without it the
//               first one is taken.
//   <verdict>   one of: keep | fix | delete | unjudged. `unjudged` is the audit
//               driver's own: no evaluator has judged the test at this content.
//   [artifact]  REQUIRED for a non-keep verdict; a machine-checkable string
//               (the cited sibling for a redundancy delete, the specific
//               unreachable assertion / missing-interaction note for a fix,
//               the reason for an unjudged).
//               Omitted for keep.
//
// The ledger line (frozen schema the merge presence gate reads):
//   {"schema":1,"file":"<repo-rel>","fullName":"<vitest fullName>",
//    "signal":"sha256:...","verdict":"keep"|"fix"|"delete"|"unjudged",
//    "auditedAt":"<iso>","artifact":"<...>"}   (artifact optional)
//
// IDENTITY: `signal` is the SAME sha256-of-normalized-test-call the shared
// test-signal extractor (.gaia/scripts/test-signals/extract-test-signals.mjs)
// computes. This writer
// reuses that helper directly (spawns it, matches the named test's fullName),
// so the signal byte-matches what the presence-gate
// recompute produces. It does NOT reinvent the identity primitive.
//
// Ledger path: .gaia/local/worthiness-ledger/<tree-key>/worthiness.jsonl
// (append-only, gitignored, grows-forever), a directory keyed per tree.
// Both the tree-key subpath and
// the anchoring on the ACTING tree's own root (never a repo-relative literal)
// are resolved by shelling out to the one canonical definition,
// .claude/hooks/lib/worthiness-ledger.sh, so this writer and its reader
// (.claude/hooks/worthiness-presence-check.sh) never hand-build the path
// independently. Override with WORTHINESS_LEDGER_PATH (the test seam;
// production leaves it unset).
//
// Exit 0 on a successful append. Exit non-zero with a one-line stderr message
// on a bad argument, an unknown verdict, a missing artifact for a non-keep, an
// unreadable file, a signal-helper failure, a fullName (at [signal], when given)
// the file does not contain, an unresolvable tree root, or an unwritable ledger. The evaluator
// edits no files; this writer only ever appends to the gitignored ledger.

import {execFileSync} from 'node:child_process';
import {appendFileSync, mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));

const SIGNAL_HELPER = path.join(
  SCRIPTS_DIR,
  '..',
  'test-signals',
  'extract-test-signals.mjs',
);

// The one canonical worthiness-ledger path resolver (see
// .claude/hooks/lib/worthiness-ledger.sh's own header). Shelled out to
// rather than reimplemented, so this writer never becomes a second,
// independently-drifting copy of the tree-keyed path literal.
const WORTHINESS_LEDGER_LIB = path.join(
  SCRIPTS_DIR,
  '..',
  '..',
  '..',
  '.claude',
  'hooks',
  'lib',
  'worthiness-ledger.sh',
);

const VERDICTS = new Set(['keep', 'fix', 'delete', 'unjudged']);

const fail = (message, code) => {
  process.stderr.write(`append-worthiness: ${message}\n`);
  process.exit(code);
};

const [file, fullName, verdict, artifact, wantedSignal] = process.argv.slice(2);

if (!file || !fullName || !verdict) {
  fail(
    'usage: append-worthiness.mjs <repo-rel-test-path> <fullName> <verdict> [artifact] [signal]',
    2,
  );
}

if (!VERDICTS.has(verdict)) {
  fail(`unknown verdict "${verdict}" (expected keep | fix | delete | unjudged)`, 3);
}

// Each non-keep verdict carries a machine-checkable artifact, so an all-keep
// run with no artifacts is a detectable contradiction downstream.
if (verdict !== 'keep' && !artifact) {
  fail(`verdict "${verdict}" requires a machine-checkable artifact argument`, 4);
}

// Reuse the test-signals helper. Spawning it (rather than recomputing the
// hash here) guarantees the signal byte-matches the canonical primitive.
let signalNdjson;
try {
  signalNdjson = execFileSync('node', [SIGNAL_HELPER, file], {encoding: 'utf8'});
} catch (err) {
  fail(`signal helper failed for ${file}: ${err.message}`, 5);
}

const signal = signalNdjson
  .trim()
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  })
  .find(
    (entry) =>
      entry &&
      entry.fullName === fullName &&
      (!wantedSignal || entry.signal === wantedSignal),
  )?.signal;

if (!signal) {
  const atSignal = wantedSignal ? ` at signal ${wantedSignal}` : '';

  fail(`no test named "${fullName}"${atSignal} found in ${file}`, 6);
}

const record = {
  schema: 1,
  file,
  fullName,
  signal,
  verdict,
  auditedAt: new Date().toISOString(),
};
if (artifact) {
  record.artifact = artifact;
}

// Resolve the default ledger path via the shared resolver, anchored on the
// ACTING tree's own root and keyed to it, not a cwd-relative literal, so
// this writer and its reader (.claude/hooks/worthiness-presence-check.sh)
// agree on where a given tree's observations live. Skipped entirely when the
// test seam overrides the path.
let ledgerPath = process.env.WORTHINESS_LEDGER_PATH;
if (!ledgerPath) {
  try {
    ledgerPath = execFileSync('bash', [WORTHINESS_LEDGER_LIB], {
      encoding: 'utf8',
    }).trim();
  } catch (err) {
    fail(`cannot resolve the worthiness ledger path: ${err.message}`, 8);
  }
  if (!ledgerPath) {
    fail(
      'cannot resolve the worthiness ledger path: worthiness-ledger.sh returned no path',
      8,
    );
  }
}

try {
  mkdirSync(path.dirname(ledgerPath), {recursive: true});
  appendFileSync(ledgerPath, JSON.stringify(record) + '\n');
} catch (err) {
  fail(`cannot append to ledger ${ledgerPath}: ${err.message}`, 7);
}

// The shared .gaia/scripts stdout-exit idiom: never process.exit() on the
// success path, so a pending stdout write is never truncated. This helper
// reports through the ledger file and writes no stdout at all, which is why it
// carries no EPIPE listener; the sibling helpers that do write one install it
// beside their write.
process.exitCode = 0;
