#!/usr/bin/env bats
#
# Doc-conformance suite for the shared worthiness step reference.
#
# .claude/skills/gaia/references/worthiness-step.md owns the dispatch of
# the worthiness step. This suite pins:
#
#   - no file under .claude or .gaia/scripts runs the ledger writer with node;
#   - maintainer-only markers balanced.
#
# Assertion style: .claude/rules/bats-assertions.md.

# shellcheck disable=SC2016
setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  REFERENCES="$REPO_ROOT/.claude/skills/gaia/references"
  REF="$REFERENCES/worthiness-step.md"
  LIFECYCLE="$REFERENCES/work-lifecycle.md"
  DEBT="$REFERENCES/debt.md"
  MERGE_WORKFLOW="$REPO_ROOT/wiki/concepts/PR Merge Workflow.md"
}

# ---------- helpers ----------

# no_node_invocation_of_writer <dir>...: no file outside the writer, the test
# suites and the tests directories runs the ledger writer with node.
no_node_invocation_of_writer() {
  local hits
  hits=$(grep -rnE 'node [^#]*append-worthiness\.mjs' "$@" \
    --exclude='append-worthiness.mjs' --exclude='*.bats' --exclude='*.test.ts' --exclude-dir=tests --exclude-dir=__tests__ --exclude-dir=node_modules 2>/dev/null || true)
  [ -z "$hits" ]
}

# markers_balanced <file>
markers_balanced() {
  local opened closed
  opened=$(grep -c 'gaia:maintainer-only:start' "$1" || true)
  closed=$(grep -c 'gaia:maintainer-only:end' "$1" || true)
  [ "$opened" -eq "$closed" ]
}

# ---------- one invoker of the writer ----------

@test "nothing under .claude or .gaia/scripts runs the ledger writer with node" {
  no_node_invocation_of_writer "$REPO_ROOT/.claude" "$REPO_ROOT/.gaia/scripts"
}

# ---------- markers ----------

@test "every changed page keeps maintainer-only markers balanced" {
  local file
  for file in "$REF" "$LIFECYCLE" "$DEBT" "$MERGE_WORKFLOW" \
    "$REPO_ROOT/.claude/agents/worthiness-evaluator.md" \
    "$REPO_ROOT/wiki/decisions/Worthiness Audit.md" \
    "$REPO_ROOT/wiki/decisions/Worthiness Presence Gate.md" \
    "$REPO_ROOT/wiki/decisions/Quality Gate.md" \
    "$REPO_ROOT/wiki/modules/Claude Integration.md"; do
    markers_balanced "$file"
  done
}
