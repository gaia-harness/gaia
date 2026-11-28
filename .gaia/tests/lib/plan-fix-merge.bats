#!/usr/bin/env bats
#
# The plan review's merge check (plan-fix-merge.mjs): after parallel fixers
# edited private batch copies, it refuses out-of-batch entries, foreign batch
# files, changed shared files and changed self-check waiver lines, and writes
# the one fixes file the drop check reads. Plan folders, snapshots and batch
# folders are built under $BATS_TEST_TMPDIR.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  MERGE_CHECK="$REPO_ROOT/.gaia/scripts/spec/plan-fix-merge.mjs"
  DROP_CHECK="$REPO_ROOT/.gaia/scripts/spec/drop-check.mjs"
  AUDIT_DOC="$REPO_ROOT/.claude/skills/gaia/references/plan/decomposition-audit.md"
  FIXER_DOC="$REPO_ROOT/.claude/skills/gaia/references/plan/plan-fixer.md"
  PLAN="$BATS_TEST_TMPDIR/plan"
  SNAPSHOT="$BATS_TEST_TMPDIR/snapshot"
  SCRATCH="$BATS_TEST_TMPDIR/scratch"
  CLUSTERS="$PLAN/review/clusters.json"
  FIXES="$PLAN/audit/fixes.json"
  mkdir -p "$PLAN/audit" "$PLAN/review" "$SCRATCH/batch-1" "$SCRATCH/batch-2"
  local name
  for name in orchestrator-parts.md task-a.md task-b.md; do
    printf '# %s\n' "$name" >"$PLAN/$name"
  done
  printf '# readme\n- self-check waiver: keep this\n' >"$PLAN/README.md"
  printf '{"findings":[{"id":"DP-001"},{"id":"DP-004"},{"id":"DP-005"}]}\n' >"$PLAN/audit/DP.json"
  printf '{"findings":[{"id":"CG-001"},{"id":"CG-002"}]}\n' >"$PLAN/audit/CG.json"
  cat >"$CLUSTERS" <<'JSON'
{"clusters":[
  {"id":"C1","findings":["DP-001","CG-001"],"route":"local","files":["task-a.md","README.md"],"fix":"x"},
  {"id":"C2","findings":["CG-002"],"route":"local","files":["task-b.md"],"fix":"x"},
  {"id":"C3","findings":["DP-004"],"route":"graph"},
  {"id":"C4","findings":["DP-005"],"route":"rejected"}]}
JSON
  mkdir -p "$SNAPSHOT/audit" "$SNAPSHOT/review"
  cp "$PLAN"/*.md "$SNAPSHOT/"
  cp "$PLAN"/audit/*.json "$SNAPSHOT/audit/"
  cp "$CLUSTERS" "$SNAPSHOT/review/"
  cp "$PLAN/task-a.md" "$PLAN/README.md" "$SCRATCH/batch-1/"
  cp "$PLAN/task-b.md" "$SCRATCH/batch-2/"
  write_entries 1 '[{"finding":"DP-001","route":"spec"},{"finding":"CG-001","route":"spec"}]'
  write_entries 2 '[{"finding":"CG-002","route":"spec"}]'
}

write_entries() { # batch number, entries array
  printf '{"entries":%s}\n' "$2" >"$SCRATCH/entries-$1.json"
}

merge() {
  run node "$MERGE_CHECK" --clusters "$CLUSTERS" --findings "$PLAN/audit" \
    --plan "$PLAN" --pre "$SNAPSHOT" --fixes "$FIXES" \
    --batch 1="$SCRATCH/batch-1" --entries 1="$SCRATCH/entries-1.json" \
    --batch 2="$SCRATCH/batch-2" --entries 2="$SCRATCH/entries-2.json"
}

# step <n>: the text of numbered 4.6b step <n>, through the line before the next one.
step() {
  awk -v n="$1" '
    /^## 4\.6b/ { in_apply = 1 }
    in_apply && $0 ~ "^" n "\\. " { on = 1; print; next }
    on && /^[0-9]+\. / { exit }
    on && /^$/ { exit }
    on { print }
  ' "$AUDIT_DOC"
}

@test "an accepted two-batch merge writes one fixes file with every finding once, graph findings as route plan with no edits and rejected ones as route rejected, which the drop check accepts, and 4.6b states that a missing or malformed entries file remakes that batch folder from the snapshot and re-dispatches it once with a second miss applied by this thread, that entries files land in the scratchpad and are classified only after the completion notification, that only after the merge exits 0 this thread copies each batch folder back with plain cp to the main-checkout plan paths and re-renders with planner.md's render command for a renders yes batch, and that this thread writes one Audit notes line per applied cluster while plan-fixer.md forbids a fixer Audit notes and waiver-line edits" {
  merge
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  local expected
  expected='{"fixes":[{"finding":"DP-004","route":"plan"},{"finding":"DP-005","route":"rejected"},{"finding":"DP-001","route":"spec"},{"finding":"CG-001","route":"spec"},{"finding":"CG-002","route":"spec"}]}'
  [ "$(tr -d ' \n' <"$FIXES")" = "$expected" ]

  run node "$DROP_CHECK" --mode plan --fixes "$FIXES" --findings "$PLAN/audit" \
    --pre "$SNAPSHOT" --post "$PLAN"
  [ "$status" -eq 0 ]

  local seven nine ten
  seven="$(step 7)"
  nine="$(step 9)"
  ten="$(step 10)"
  grep -qF 'A missing or malformed entries file remakes that batch folder from the snapshot' <<<"$seven"
  grep -qF 're-dispatches that batch once' <<<"$seven"
  grep -qF 'this thread applies the batch itself' <<<"$seven"
  grep -qF 'After each completion notification, never at the moment the dispatch call returns' <<<"$seven"
  grep -qF 'scratchpad' <<<"$seven"
  grep -qF 'On exit 0, copy each batch folder' <<<"$nine"
  grep -qF 'plain `cp`, to the main-checkout paths' <<<"$nine"
  grep -qF '`renders yes`' <<<"$nine"
  grep -qF 'planner.md' <<<"$nine"
  grep -qF 'Write one `## Audit notes` line per applied cluster' <<<"$ten"
  grep -qF 'this thread, never a fixer' <<<"$ten"
  grep -qF 'never write an `## Audit notes` line' "$FIXER_DOC"
  grep -qF 'never write, edit or remove a `- self-check waiver:` line' "$FIXER_DOC"
}

@test "a shared plan file, an audit file or the clusters file changed during the fixer wave, or a batch folder holding another batch's file, refuses naming the file, and 4.6b states that a shared-file refusal is restored from the snapshot and every batch re-dispatched once, and that git status captured before and after the fixers (the main checkout too in a linked worktree) stops on a difference naming the file with nothing restored" {
  printf 'edited outside the copy\n' >>"$PLAN/task-b.md"
  merge
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-merge: task-b.md: changed in the shared plan folder' <<<"$output"
  [ ! -e "$FIXES" ]
  cp "$SNAPSHOT/task-b.md" "$PLAN/task-b.md"

  printf '\n' >>"$PLAN/audit/DP.json"
  merge
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-merge: audit/DP.json: changed in the shared plan folder' <<<"$output"
  cp "$SNAPSHOT/audit/DP.json" "$PLAN/audit/DP.json"

  printf '\n' >>"$CLUSTERS"
  merge
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-merge: review/clusters.json: changed in the shared plan folder' <<<"$output"
  cp "$SNAPSHOT/review/clusters.json" "$CLUSTERS"

  cp "$PLAN/task-b.md" "$SCRATCH/batch-1/task-b.md"
  merge
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-merge: batch 1: task-b.md: not a file of this batch' <<<"$output"
  rm "$SCRATCH/batch-1/task-b.md"

  merge
  [ "$status" -eq 0 ]

  local eight nine
  eight="$(step 8)"
  nine="$(step 9)"
  grep -qF 'a line naming a shared-folder file' <<<"$nine"
  grep -qF 'restores that file from the snapshot and re-dispatches every batch once' <<<"$nine"
  grep -qF 'Capture both `git status` listings again; any difference stops the step naming the files, and nothing is restored automatically.' <<<"$eight"
  grep -qF 'git status --porcelain --untracked-files=all' "$AUDIT_DOC"
  grep -qF 'in a linked worktree, also with `git -C <main checkout root>`' "$AUDIT_DOC"
}

@test "a fixer entry for another batch's finding refuses naming the finding and the batch, a fixer entry with route rejected or plan refuses naming the finding, and a batch copy of README.md whose self-check waiver line changed refuses naming the batch" {
  write_entries 1 '[{"finding":"DP-001","route":"spec"},{"finding":"CG-001","route":"spec"},{"finding":"CG-002","route":"spec"}]'
  merge
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-merge: batch 1: CG-002: not a finding of this batch' <<<"$output"

  write_entries 1 '[{"finding":"DP-001","route":"rejected"},{"finding":"CG-001","route":"plan"}]'
  merge
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-merge: batch 1: DP-001: route rejected; a fixer entry carries route spec' <<<"$output"
  grep -qF 'plan-fix-merge: batch 1: CG-001: route plan; a fixer entry carries route spec' <<<"$output"

  write_entries 1 '[{"finding":"DP-001","route":"spec"},{"finding":"CG-001","route":"spec"}]'
  sed 's/keep this/changed by a fixer/' "$SNAPSHOT/README.md" >"$SCRATCH/batch-1/README.md"
  merge
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-merge: batch 1: README.md: a self-check waiver line changed since the snapshot; only the planner writes one' <<<"$output"
  [ ! -e "$FIXES" ]
}

@test "an unapplied cluster's findings are written as route rejected with no edits and its entries dropped, an unapplied id outside the batch refuses naming it, and a non-list unapplied exits 2" {
  write_entries 1 '[{"finding":"DP-001","route":"spec"},{"finding":"CG-001","route":"spec"}]'
  printf '{"entries":[{"finding":"CG-002","route":"spec"}],"unapplied":["C2"]}\n' >"$SCRATCH/entries-2.json"
  merge
  [ "$status" -eq 0 ]
  local expected
  expected='{"fixes":[{"finding":"CG-002","route":"rejected"},{"finding":"DP-004","route":"plan"},{"finding":"DP-005","route":"rejected"},{"finding":"DP-001","route":"spec"},{"finding":"CG-001","route":"spec"}]}'
  [ "$(tr -d ' \n' <"$FIXES")" = "$expected" ]

  printf '{"entries":[{"finding":"CG-002","route":"spec"}],"unapplied":["C9"]}\n' >"$SCRATCH/entries-2.json"
  merge
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-merge: batch 2: C9: unapplied names no cluster of this batch' <<<"$output"
  [ ! -e "$FIXES" ]

  printf '{"entries":[],"unapplied":"C2"}\n' >"$SCRATCH/entries-2.json"
  merge
  [ "$status" -eq 2 ]
  grep -qF 'unapplied is not a list of cluster ids' <<<"$output"
}
