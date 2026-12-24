#!/usr/bin/env bats
#
# `gaia audit run` from the shipped bundle: a stub-style environment variable
# changes nothing, and the review child's guard lets a reviewer read the brief
# the driver writes under the main checkout and points a refused path at the
# Read tool.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/audit-driver.bats

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  BUNDLE="$REPO_ROOT/.gaia/cli/gaia"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  TREE="$TEMPORARY_DIRECTORY/tree"
  FAKE_BIN="$TEMPORARY_DIRECTORY/bin"
  mkdir -p "$TREE/.gaia/cli" "$FAKE_BIN"
  # The driver runs only as its main checkout's own bundle, so the tree holds one.
  cp "$BUNDLE" "$TREE/.gaia/cli/gaia"
  BUNDLE="$TREE/.gaia/cli/gaia"
  git -C "$TREE" init -q -b feat/x
  git -C "$TREE" add -A
  git -C "$TREE" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false commit -q -m init
  # A claude above any floor, and a gh that records each call and cannot read the PR.
  printf '#!/bin/sh\necho "9.9.9 (Claude Code)"\n' >"$FAKE_BIN/claude"
  printf '#!/bin/sh\necho "$*" >>"%s"\nexit 1\n' "$TEMPORARY_DIRECTORY/gh-calls" >"$FAKE_BIN/gh"
  printf '#!/bin/sh\ntouch "%s"\n' "$TEMPORARY_DIRECTORY/stub-ran" >"$TEMPORARY_DIRECTORY/stub.sh"
  chmod +x "$FAKE_BIN/claude" "$FAKE_BIN/gh" "$TEMPORARY_DIRECTORY/stub.sh"
}

# bats test_tags=protected
@test "gaia audit run ignores stub-style environment variables: preflight still asks gh and refuses" {
  run --separate-stderr env PATH="$FAKE_BIN:$PATH" \
    AV1_STUB="$TEMPORARY_DIRECTORY/stub.sh" AV1_GATE_STUB="$TEMPORARY_DIRECTORY/stub.sh" AV1_NO_GH=1 \
    node "$BUNDLE" audit run --pr 7 --root "$TREE"
  [ "$status" -eq 2 ] || { echo "status $status: $stderr" >&2; return 1; }
  [ "$stderr" = 'gaia audit: refused: cannot read PR 7 with gh' ] || { echo "stderr: $stderr" >&2; return 1; }
  [ "$(cat "$TEMPORARY_DIRECTORY/gh-calls")" = 'pr view 7 --json baseRefName,headRefOid,state' ] || { echo "gh was not asked" >&2; return 1; }
  [ ! -e "$TEMPORARY_DIRECTORY/stub-ran" ] || { echo "a stub ran" >&2; return 1; }
  [ ! -e "$TREE/.gaia/local" ] || { echo "a refused audit wrote local state" >&2; return 1; }
}

@test "the review guard lets a child Read the brief under the main checkout's run folder" {
  local log="$BATS_TEST_TMPDIR/guard.jsonl" brief
  brief="$REPO_ROOT/.gaia/local/runs/feat/x/audit/2026-12-06T00-00-00.000Z/brief.md"
  run bash "$REPO_ROOT/.gaia/scripts/audit-code-review-guard.sh" "$log" "$TREE" \
    < <(jq -nc --arg path "$brief" '{tool_name: "Read", tool_input: {file_path: $path}}')
  [ "$status" -eq 0 ]
  [ -z "$output" ] || { echo "guard answered: $output" >&2; return 1; }
  [ ! -s "$log" ]
}

@test "the review guard's path refusal says to Read a file the prompt names outside the review root" {
  local log="$BATS_TEST_TMPDIR/guard.jsonl" outside="$TEMPORARY_DIRECTORY/design-choices.md" reason
  run bash "$REPO_ROOT/.gaia/scripts/audit-code-review-guard.sh" "$log" "$TREE" \
    < <(jq -nc --arg command "cat $outside" '{tool_name: "Bash", tool_input: {command: $command}}')
  [ "$status" -eq 0 ]
  jq -e '.hookSpecificOutput.permissionDecision == "deny"' <<<"$output"
  reason="$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")"
  [[ "$reason" == *'outside the review root that the prompt names, open it with the Read tool, in a call of its own.'* ]] || { echo "reason: $reason" >&2; return 1; }
}
