#!/usr/bin/env bats

# A call a guard denies stays denied behind a long run of leading assignments or
# reserved words. A hook past its timeout does not block, so the guard has to
# reach its verdict, not merely hold the right rule: the CPU bound kills a run
# that grows too costly and leaves margin under the runtime's default hook
# timeout, since .claude/settings.json sets none for these hooks.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  SOURCE_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  HOOKS="$SOURCE_ROOT/.claude/hooks"
}

# bats test_tags=protected
@test "a commit-hook bypass, a pattern kill and a dotenv read stay denied behind a long run of assignments or reserved words" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json" row hook prefix denied run_of_prefixes failures=''

  # <hook>|<prefix repeated to a megabyte>|<denied command>
  for row in \
    'block-no-verify|A=1 |git commit --no-verify -m x' \
    'block-no-verify|! |git commit --no-verify -m x' \
    'block-pattern-kill|A=1 |pkill -f node' \
    'block-pattern-kill|! |pkill -f node' \
    'block-sensitive-read|A=1 |cat .env' \
    'block-sensitive-read|! |cat .env'; do
    IFS='|' read -r hook prefix denied <<<"$row"
    run_of_prefixes=$prefix
    while [ "${#run_of_prefixes}" -lt 1000000 ]; do run_of_prefixes+=$run_of_prefixes; done
    printf '%s%s' "$run_of_prefixes" "$denied" |
      jq -Rs --arg directory "$SOURCE_ROOT" \
        '{tool_name: "Bash", cwd: $directory, tool_input: {command: .}}' >"$payload_file"

    run bash -c 'cd "$1" && ulimit -t 45 && /bin/bash "$2" <"$3"' _ \
      "$SOURCE_ROOT" "$HOOKS/$hook.sh" "$payload_file"
    [ "$status" -eq 0 ] && grep -qE '"permissionDecision"[[:space:]]*:[[:space:]]*"deny"' <<<"$output" ||
      failures="$failures"$'\n'"status $status: $row"
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}
