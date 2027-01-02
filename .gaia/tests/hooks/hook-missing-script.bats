#!/usr/bin/env bats
#
# Every hook registered with `"onFailure": "block"` refuses a call when its
# script is missing from the checkout, and the refusal gives the way out.
# A session that leaves a worktree keeps that worktree's registrations, so a
# script only that branch has is then missing. The merge check is the exception:
# without its script a call is refused only when its tool input holds `gh`, `pr`
# and `merge` in that order, anywhere and inside other words, so a few commands
# that are not merges are refused too
# (pr-merge-audit-check-registration.bats).
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  CHECKOUT="$BATS_TEST_TMPDIR/checkout"
  mkdir -p "$CHECKOUT/.claude/hooks"
  git -C "$CHECKOUT" init -q
  SETTINGS_FILES=("$REPO_ROOT/.claude/settings.json" "$REPO_ROOT/apps/web/.claude/settings.json")
}

# blocking_commands <settings file>: each command registered to block on failure, the merge check's aside, one per line.
blocking_commands() {
  jq -r '.hooks[][] | .hooks[] | select(.onFailure == "block") | .command | select(contains("/pr-merge-audit-check.sh\"") | not)' "$1"
}

script_of() { grep -oE '[a-z-]+\.sh' <<<"$1" | head -1; }

# entering_commands <settings file>: the blocking PreToolUse commands whose matcher covers EnterWorktree.
entering_commands() {
  jq -r '.hooks.PreToolUse[]
    | (.matcher // "") as $matcher
    | select($matcher == "" or $matcher == "*" or ("EnterWorktree" | test("^(?:" + $matcher + ")$")))
    | .hooks[] | select(.onFailure == "block") | .command' "$1"
}

# run_registered <command> <payload>: as Claude Code runs it, from inside the checkout.
run_registered() {
  STATUS=0
  OUT=$(cd "$CHECKOUT" && printf '%s' "$2" | sh -c "$1" 2>&1) || STATUS=$?
}

refused_with_the_way_out() { # <script> <case>
  [ "$STATUS" -eq 2 ] || { echo "FAIL $1, $2: exit $STATUS: $OUT"; return 1; }
  grep -qF "the hook script $1 is missing" <<<"$OUT" || { echo "FAIL $1, $2: script not named: $OUT"; return 1; }
  grep -qF 'call EnterWorktree' <<<"$OUT" || { echo "FAIL $1, $2: no way out: $OUT"; return 1; }
  grep -qF '! git pull --ff-only' <<<"$OUT" || { echo "FAIL $1, $2: no way out without a worktree: $OUT"; return 1; }
  grep -qF 'its branch is not merged' <<<"$OUT" || { echo "FAIL $1, $2: sent back into a merged worktree: $OUT"; return 1; }
}

# bats test_tags=protected
@test "a blocking hook whose script is missing refuses the call and gives the way out" {
  local file command count
  for file in "${SETTINGS_FILES[@]}"; do
    count=0
    while IFS= read -r command; do
      count=$((count + 1))
      run_registered "$command" '{"tool_name":"Bash","tool_input":{"command":"ls"}}'
      refused_with_the_way_out "$(script_of "$command")" "$file" || return 1
    done < <(blocking_commands "$file")
    [ "$count" -gt 0 ] || { echo "FAIL: no blocking registration in $file"; return 1; }
  done
}

@test "with the script of a hook that matches EnterWorktree missing, only EnterWorktree and ToolSearch go through, by the payload's own tool_name" {
  local file command script payload count
  for file in "${SETTINGS_FILES[@]}"; do
    count=0
    while IFS= read -r command; do
      count=$((count + 1))
      script="$(script_of "$command")"
      for payload in \
        '{"tool_name":"EnterWorktree","tool_input":{"path":"/x"}}' \
        '{"tool_name":"ToolSearch","tool_input":{"query":"select:EnterWorktree"}}'; do
        run_registered "$command" "$payload"
        [ "$STATUS" -eq 0 ] || { echo "FAIL $script: payload [$payload] exited $STATUS: $OUT"; return 1; }
      done
      for payload in \
        '{"tool_name":"mcp__x__y","tool_input":{"tool_name":"EnterWorktree"}}' \
        '{"tool_name":"EnterWorktree"' \
        '{"tool_name":"EnterWorktree"} trailing' \
        ''; do
        run_registered "$command" "$payload"
        refused_with_the_way_out "$script" "payload [$payload]" || return 1
      done
    done < <(entering_commands "$file")
    [ "$count" -gt 0 ] || { echo "FAIL: no blocking registration matching EnterWorktree in $file"; return 1; }
  done
}

@test "a blocking hook whose script is present keeps its exit code, output and payload" {
  local file command script code
  for file in "${SETTINGS_FILES[@]}"; do
    while IFS= read -r command; do
      script="$(script_of "$command")"
      for code in 0 1 2 126 127; do
        printf '#!/bin/sh\ncat\nexit %s\n' "$code" >"$CHECKOUT/.claude/hooks/$script"
        chmod +x "$CHECKOUT/.claude/hooks/$script"
        run_registered "$command" 'the payload'
        [ "$STATUS" -eq "$code" ] && [ "$OUT" = 'the payload' ] || { echo "FAIL $script: exit $STATUS for $code: $OUT"; return 1; }
      done
      rm "$CHECKOUT/.claude/hooks/$script"
    done < <(blocking_commands "$file")
  done
}

@test "a refusal reads the whole payload, so a large one does not break the pipe" {
  local file command big="$BATS_TEST_TMPDIR/big" writer
  { printf '{"tool_name":"Write" broken '; head -c 3000000 /dev/zero | tr '\0' a; } >"$big"
  for file in "${SETTINGS_FILES[@]}"; do
    while IFS= read -r command; do
      writer=$(cd "$CHECKOUT" && { cat "$big" 2>/dev/null; echo "$?" >"$BATS_TEST_TMPDIR/writer"; } | sh -c "$command" 2>/dev/null; cat "$BATS_TEST_TMPDIR/writer")
      [ "$writer" = 0 ] || { echo "FAIL $(script_of "$command"): the writer exited $writer"; return 1; }
    done < <(blocking_commands "$file")
  done
}
