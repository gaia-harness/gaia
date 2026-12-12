#!/usr/bin/env bats

# A call a guard denies stays denied when bash cannot create a here-string temp
# file. bash 3.2 writes every here-string to a temp file; bash 5.1 and later
# does so only for a value larger than a pipe holds, so each denied call carries
# a value above that size. `ulimit -f 0` with XFSZ ignored makes every file
# write fail while pipes keep working.
#
# Each hook is named with its `.sh` basename, lib/reader-operands.sh (sourced by
# block-sensitive-read.sh) included, because CI's change-scoped legs select a
# suite by the basenames of the changed files.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  HOOKS="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.claude/hooks"
}

# is_denied_by <hook>: the last `run` blocked the call. The two hooks that refuse
# an unreadable payload with exit 2 before their checks must emit a deny
# decision, or a failed read would pass the row without any check running; the
# others may also block by exit 2.
is_denied_by() {
  case "$1" in
    block-pr-reviewer-audit-read.sh | block-secrets-write.sh) ;;
    *) [ "$status" -eq 2 ] && return 0 ;;
  esac
  [ "$status" -eq 0 ] || return 1
  grep -qE '"permissionDecision"[[:space:]]*:[[:space:]]*"deny"' <<<"$output"
}

# bats test_tags=protected
@test "a denied call stays denied when bash cannot create a here-string temp file" {
  local padding payload_file="$BATS_TEST_TMPDIR/payload.json"
  local interpreter row hook tool field value rows failures=''
  printf -v padding '%070000d' 0

  # <hook>|<tool>|<tool_input field>|<denied value>; PAD becomes the large value,
  # \n a newline.
  rows=(
    'block-pr-reviewer-audit-read.sh|Read|file_path|.gaia/local/audit/PAD'
    'block-pr-reviewer-audit-read.sh|Glob|pattern|.gaia/local/audit/PAD'
    'block-pr-reviewer-audit-read.sh|Bash|command|cat .gaia/local/audit/x PAD'
    'block-pr-reviewer-audit-read.sh|Bash|command|cat .gaia/local/./runs/x PAD'
    'block-pr-reviewer-audit-read.sh|Bash|command|grep -r PAD .gaia'
    # The fake key id is split so this file holds no secret-shaped literal.
    'block-secrets-write.sh|Write|content|AKIA''IOSFODNN7EXAMPLE PAD'
    'block-rm-rf.sh|Bash|command|rm -rf / PAD'
    'block-rm-rf.sh|Bash|command|rm -rf --no-preserve-root / PAD'
    'block-no-verify.sh|Bash|command|git commit --no-verify -m PAD'
    'block-no-verify.sh|Bash|command|git -c core.hooksPath=/dev/null commit -m PAD'
    'block-pattern-kill.sh|Bash|command|pkill -f node PAD'
    'block-pattern-kill.sh|Bash|command|echo node | xargs pkill PAD'
    'block-pattern-kill.sh|Bash|command|kill -9 -1 PAD'
    'block-sensitive-read.sh|Read|file_path|/repo/PAD/.env'
    'block-sensitive-read.sh|Bash|command|cat .env PAD'
    'block-sensitive-read.sh|Bash|command|printenv\n: PAD'
  )

  for interpreter in bash /bin/bash; do
    # Arms the table: a here-string of this size must fail under the limit.
    run "$interpreter" -c 'trap "" XFSZ; ulimit -f 0; cat <<<"$1" >/dev/null' _ "$padding"
    [ "$status" -ne 0 ] || return 1

    for row in "${rows[@]}"; do
      IFS='|' read -r hook tool field value <<<"$row"
      value=${value//PAD/$padding}
      value=${value//'\n'/$'\n'}
      printf '%s' "$value" | jq -Rs --arg tool "$tool" --arg field "$field" '{
        tool_name: $tool,
        hook_event_name: "PreToolUse",
        session_id: "no-temp-file-test",
        agent_id: "no-temp-file-agent",
        agent_type: "pr-reviewer",
        tool_input: {($field): .}
      }' >"$payload_file"

      # The row proves nothing unless the call is denied with temp files working.
      run "$interpreter" -c '"$0" "$1" <"$2"' "$interpreter" "$HOOKS/$hook" "$payload_file"
      is_denied_by "$hook" || failures="$failures"$'\n'"$interpreter, temp files working, status $status: $row"

      run "$interpreter" -c 'trap "" XFSZ; ulimit -f 0; "$0" "$1" <"$2"' \
        "$interpreter" "$HOOKS/$hook" "$payload_file"
      is_denied_by "$hook" || failures="$failures"$'\n'"$interpreter, no temp file, status $status: $row"
    done
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}
