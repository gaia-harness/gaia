#!/usr/bin/env bats
#
# The Quality Gate page is the one home of the smaller gate the audit unit runs.
# audit-gate-owed.sh carries the Quick check pattern gate.ts owns, and the
# frontend filter the page owns; each copy must stay equal to its owner.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  PAGE="$REPO_ROOT/wiki/decisions/Quality Gate.md"
  SCRIPT="$REPO_ROOT/.gaia/scripts/audit-gate-owed.sh"
  GATE="$REPO_ROOT/.gaia/cli/src/audit/gate.ts"
}

# The fenced block that follows the given label line (as in
# quality-gate-skip-predicate.bats).
page_block() {
  awk -v label="$1:" '
    $0 == label { armed = 1; next }
    armed && /^```bash$/ { in_block = 1; next }
    in_block && /^```$/ { exit }
    in_block { print }
  ' "$PAGE"
}

# GATE_PATH_PATTERN's regex literal, its escaped slashes unescaped for grep -E.
gate_quick_check_pattern() {
  sed -n '/^export const GATE_PATH_PATTERN =$/{n;s|^  /\(.*\)/;$|\1|;s|\\/|/|g;p;}' "$GATE"
}

page_frontend_filter_pattern() {
  page_block "Frontend filter" | sed -n "s/^grep -vE '\(.*\)'\$/\1/p"
}

script_pattern() {
  sed -n "s/^$1='\(.*\)'\$/\1/p" "$SCRIPT"
}

@test "gate.ts's Quick check pattern equals the script's" {
  gate="$(gate_quick_check_pattern)"
  [ -n "$gate" ]
  [ "$gate" = "$(script_pattern GATE_QUICK_CHECK_PATTERN)" ]
}

@test "the page frontend filter equals the script's" {
  page="$(page_frontend_filter_pattern)"
  [ -n "$page" ]
  [ "$page" = "$(script_pattern GATE_FRONTEND_FILTER_PATTERN)" ]
}
