#!/usr/bin/env bats
#
# The plan review's cluster journey: a clusters file that accounts for every
# finding once is accepted, the graph findings land in the correction input, and
# the local clusters come back as fixer batches. The cases and every refusal
# stay on plan-fix-clusters-check.bats. The plan folder is built under
# $BATS_TEST_TMPDIR.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  PLAN="$BATS_TEST_TMPDIR/plan"
  mkdir -p "$PLAN/audit"
  local name
  for name in README.md orchestrator-parts.md task-a.md task-b.md task-c.md; do
    printf '# %s\n' "$name" >"$PLAN/$name"
  done
  printf '{"findings":[{"id":"DP-001"},{"id":"DP-002"},{"id":"DP-003"}]}\n' >"$PLAN/audit/DP.json"
  printf '{"findings":[{"id":"CG-001"},{"id":"CG-002"}]}\n' >"$PLAN/audit/CG.json"
}

@test "a clusters file that accounts for every finding once is accepted, writes the correction input and prints two batches" {
  mkdir -p "$PLAN/review"
  printf '{"clusters":[
    {"id":"C1","findings":["DP-001"],"route":"graph"},
    {"id":"C2","findings":["DP-002"],"route":"rejected"},
    {"id":"C3","findings":["DP-003"],"route":"local","files":["task-a.md"],"fix":"apply it"},
    {"id":"C4","findings":["CG-001"],"route":"local","files":["task-a.md","task-b.md"],"fix":"apply it"},
    {"id":"C5","findings":["CG-002"],"route":"local","files":["task-c.md"],"fix":"apply it"}]}\n' >"$PLAN/review/clusters.json"

  run node "$REPO_ROOT/.gaia/scripts/spec/plan-fix-clusters.mjs" \
    --clusters "$PLAN/review/clusters.json" --findings "$PLAN/audit" \
    --plan "$PLAN" --correction "$PLAN/review/correction.json"

  [ "$status" -eq 0 ] || return 1
  [ -f "$PLAN/review/correction.json" ] || return 1
  [ "$(grep -c '^batch' <<<"$output")" -eq 2 ] || return 1
}
