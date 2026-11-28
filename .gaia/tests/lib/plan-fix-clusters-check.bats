#!/usr/bin/env bats
#
# The plan review's cluster check (plan-fix-clusters.mjs): the clusters file is
# validated against the findings files, the graph-only correction file is
# written, and fixer batches never share a file. Plan folders are built under
# $BATS_TEST_TMPDIR.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  CLUSTER_CHECK="$REPO_ROOT/.gaia/scripts/spec/plan-fix-clusters.mjs"
  DROP_CHECK="$REPO_ROOT/.gaia/scripts/spec/drop-check.mjs"
  PLAN="$BATS_TEST_TMPDIR/plan"
  CLUSTERS="$PLAN/review/clusters.json"
  CORRECTION="$PLAN/review/correction.json"
  mkdir -p "$PLAN/audit" "$PLAN/review"
  local name
  for name in README.md orchestrator-parts.md task-a.md task-b.md task-c.md task-d.md task-e.md; do
    printf '# %s\n' "$name" >"$PLAN/$name"
  done
  printf '{"findings":[{"id":"DP-001","note":"one"},{"id":"DP-004","note":"four"}]}\n' >"$PLAN/audit/DP.json"
  printf '{"findings":[{"id":"CG-001","note":"cg"},{"id":"CG-002","note":"cg two"}]}\n' >"$PLAN/audit/CG.json"
}

check() {
  run node "$CLUSTER_CHECK" --clusters "$CLUSTERS" --findings "$PLAN/audit" \
    --plan "$PLAN" --correction "$CORRECTION"
}

# A local cluster C1 holding every finding, naming the files in $1 (a JSON array).
local_cluster_on() {
  printf '{"clusters":[{"id":"C1","findings":["DP-001","DP-004","CG-001","CG-002"],"route":"local","files":%s,"fix":"apply it"}]}\n' \
    "$1" >"$CLUSTERS"
}

@test "a clusters file that leaves out, repeats or invents a finding id exits 1 naming the id, and a correction file under review counts no extra id for the cluster check or the drop check" {
  printf '{"findings":[{"id":"DP-004"}]}\n' >"$CORRECTION"

  printf '{"clusters":[{"id":"C1","findings":["DP-004","CG-001","CG-002"],"route":"graph"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-clusters: DP-001: not in any cluster' <<<"$output"

  printf '{"clusters":[{"id":"C1","findings":["DP-001","DP-004"],"route":"graph"},{"id":"C2","findings":["DP-001","CG-001","CG-002"],"route":"rejected"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-clusters: DP-001: in more than one cluster (C1, C2)' <<<"$output"

  printf '{"clusters":[{"id":"C1","findings":["DP-001","DP-004","CG-001","CG-002","COV-009"],"route":"graph"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-clusters: COV-009: unknown finding in cluster C1; no findings file holds it' <<<"$output"

  printf '{"clusters":[{"id":"C1","findings":["DP-001","DP-004","CG-001","CG-002"],"route":"rejected"}]}\n' >"$CLUSTERS"
  printf '{"findings":[{"id":"DP-004"}]}\n' >"$CORRECTION"
  check
  [ "$status" -eq 0 ]

  printf '{"fixes":[{"finding":"DP-001","route":"plan"},{"finding":"DP-004","route":"plan"},{"finding":"CG-001","route":"plan"},{"finding":"CG-002","route":"plan"}]}\n' >"$PLAN/audit/fixes.json"
  printf '{"findings":[{"id":"DP-004"}]}\n' >"$CORRECTION"
  run node "$DROP_CHECK" --mode plan --fixes "$PLAN/audit/fixes.json" \
    --findings "$PLAN/audit" --pre "$PLAN" --post "$PLAN"
  [ "$status" -eq 0 ]
}

@test "a local cluster with no file, a repo path, a missing task doc, an audit file, a dotdot name, a render output or a symlinked task doc exits 1 with the matching line naming the cluster and file" {
  local_cluster_on '[]'
  check
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-clusters: C1: a local cluster names no file' <<<"$output"

  local_cluster_on '["apps/web/app/root.tsx"]'
  check
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-clusters: C1: apps/web/app/root.tsx: outside the plan folder' <<<"$output"

  local_cluster_on '["task-gone.md"]'
  check
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-clusters: C1: task-gone.md: no such file in the plan folder' <<<"$output"

  local name
  for name in audit/DP.json audit/fixes.json ../README.md; do
    local_cluster_on "[\"$name\"]"
    check
    [ "$status" -eq 1 ]
    grep -qF "plan-fix-clusters: C1: $name: outside the allowed plan files (README.md, orchestrator-parts.md, task-<name>.md)" <<<"$output"
  done

  for name in ORCHESTRATOR.md KICKOFF.md; do
    local_cluster_on "[\"$name\"]"
    check
    [ "$status" -eq 1 ]
    grep -qF "plan-fix-clusters: C1: $name: a render output; name orchestrator-parts.md, whose batch re-renders it" <<<"$output"
  done

  ln -s task-b.md "$PLAN/task-link.md"
  local_cluster_on '["task-link.md"]'
  check
  [ "$status" -eq 1 ]
  grep -qF 'plan-fix-clusters: C1: task-link.md: a symlink' <<<"$output"
}

@test "local clusters sharing a file merge into one batch, an orchestrator-parts batch appends the render outputs and renders, five disjoint task docs make five batches, and graph or rejected clusters alone print no batch" {
  printf '{"findings":[{"id":"DP-001"},{"id":"DP-004"},{"id":"CG-001"},{"id":"CG-002"}]}\n' >"$PLAN/audit/DP.json"
  printf '{"findings":[{"id":"CG-003"}]}\n' >"$PLAN/audit/CG.json"

  printf '{"clusters":[
    {"id":"C1","findings":["DP-001"],"route":"local","files":["task-a.md"],"fix":"x"},
    {"id":"C2","findings":["DP-004"],"route":"local","files":["task-a.md","README.md"],"fix":"x"},
    {"id":"C3","findings":["CG-001"],"route":"local","files":["task-b.md"],"fix":"x"},
    {"id":"C4","findings":["CG-002","CG-003"],"route":"rejected"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'respawn\tno\nbatch\t1\tC1,C2\ttask-a.md,README.md\tno\nbatch\t2\tC3\ttask-b.md\tno')" ]

  printf '{"clusters":[
    {"id":"C1","findings":["DP-001","DP-004","CG-001","CG-002","CG-003"],"route":"local","files":["orchestrator-parts.md"],"fix":"x"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 0 ]
  grep -qF "$(printf 'batch\t1\tC1\torchestrator-parts.md,ORCHESTRATOR.md,KICKOFF.md\tyes')" <<<"$output"

  printf '{"clusters":[
    {"id":"C1","findings":["DP-001"],"route":"local","files":["task-a.md"],"fix":"x"},
    {"id":"C2","findings":["DP-004"],"route":"local","files":["task-b.md"],"fix":"x"},
    {"id":"C3","findings":["CG-001"],"route":"local","files":["task-c.md"],"fix":"x"},
    {"id":"C4","findings":["CG-002"],"route":"local","files":["task-d.md"],"fix":"x"},
    {"id":"C5","findings":["CG-003"],"route":"local","files":["task-e.md"],"fix":"x"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 0 ]
  [ "$(grep -c '^batch' <<<"$output")" -eq 5 ]

  printf '{"clusters":[
    {"id":"C1","findings":["DP-001","DP-004"],"route":"graph"},
    {"id":"C2","findings":["CG-001","CG-002","CG-003"],"route":"rejected"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 0 ]
  grep -q '^batch' <<<"$output" && return 1
  grep -qF "$(printf 'respawn\tyes')" <<<"$output"
}

@test "a graph cluster prints respawn yes and writes a correction file holding only the graph findings, and no graph cluster prints respawn no with an empty findings list" {
  printf '{"clusters":[
    {"id":"C1","findings":["DP-004"],"route":"graph"},
    {"id":"C2","findings":["DP-001","CG-001","CG-002"],"route":"local","files":["task-a.md"],"fix":"x"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 0 ]
  [ "$(head -n 1 <<<"$output")" = "$(printf 'respawn\tyes')" ]
  grep -qF '"note": "four"' "$CORRECTION"
  grep -qF 'CG-001' "$CORRECTION" && return 1

  printf '{"clusters":[{"id":"C1","findings":["DP-001","DP-004","CG-001","CG-002"],"route":"rejected"}]}\n' >"$CLUSTERS"
  check
  [ "$status" -eq 0 ]
  [ "$(head -n 1 <<<"$output")" = "$(printf 'respawn\tno')" ]
  [ "$(tr -d ' \n' <"$CORRECTION")" = '{"findings":[]}' ]
}

@test "a findings file holding a non-object entry or a non-list findings exits 2 naming the file and entry, never a stack trace" {
  local_cluster_on '["task-a.md"]'
  printf '{"findings":[null]}\n' >"$PLAN/audit/DP.json"
  check
  [ "$status" -eq 2 ]
  grep -qF 'DP.json: findings[0] is not an object' <<<"$output"

  printf '{"findings":"x"}\n' >"$PLAN/audit/DP.json"
  check
  [ "$status" -eq 2 ]
  grep -qF 'DP.json: findings is not a list' <<<"$output"
}
