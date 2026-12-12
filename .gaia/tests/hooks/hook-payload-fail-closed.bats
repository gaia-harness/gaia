#!/usr/bin/env bats

# Tests that each blocking hook refuses a non-empty payload the shared reader
# (.claude/hooks/lib/hook-payload.sh) cannot read, and that an advisory hook
# still exits 0 on one.
#
# Unless a case says otherwise, its payload is valid JSON whose field carries an
# escaped NUL, which bash cannot hold, so the reader returns 1 while any jq read a hook runs before it
# still parses. The command names the hook's own verb, so the hook's prefilters
# arm it.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  HOOKS="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.claude/hooks"
}

# unreadable_payload <tool> <command or file path>: a payload whose
# tool_input.command and tool_input.file_path end in a NUL.
unreadable_payload() {
  jq -nc --arg tool "$1" --arg value "$2" '{
    tool_name: $tool,
    hook_event_name: "PreToolUse",
    session_id: "fail-closed-test",
    agent_id: "fail-closed-agent",
    agent_type: "pr-reviewer",
    tool_input: {command: ($value + "\u0000"), file_path: ($value + "\u0000")}
  }'
}

# assert_refuses_unreadable <hook> <tool> <command or file path>
assert_refuses_unreadable() {
  local payload
  payload=$(unreadable_payload "$2" "$3")
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/$1"
  [ "$status" -eq 2 ] || return 1
  [[ "$output" == *"BLOCKED: $1 cannot read this call's hook payload"* ]] || return 1
}

# bats test_tags=protected
@test "block-fork-pr-checkout.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-fork-pr-checkout.sh Bash 'gh pr checkout 1'
}

# bats test_tags=protected
@test "block-handrolled-pr-poll.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-handrolled-pr-poll.sh Bash 'until gh pr view 1 --json state; do sleep 30; done'
}

# bats test_tags=protected
@test "block-invalid-pr-title.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-invalid-pr-title.sh Bash 'gh pr create --title x'
}

# bats test_tags=protected
@test "block-machine-local-ref-gh-text.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-machine-local-ref-gh-text.sh Bash 'gh pr create --body x'
}

# bats test_tags=protected
@test "block-main-destructive-git.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-main-destructive-git.sh Bash 'git reset --hard'
}

# bats test_tags=protected
@test "block-no-verify.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-no-verify.sh Bash 'git commit --no-verify'
}

# bats test_tags=protected
@test "block-pattern-kill.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-pattern-kill.sh Bash 'pkill -f node'
}

# bats test_tags=protected
@test "block-pr-create-without-draft.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-pr-create-without-draft.sh Bash 'gh pr create'
}

# bats test_tags=protected
@test "block-pr-reviewer-audit-read.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-pr-reviewer-audit-read.sh Read '.gaia/local/audit/x'
  local hook=block-pr-reviewer-audit-read.sh

  # Names the reviewer, but the JSON is truncated.
  run bash -c 'printf "%s" "$1" | bash "$2"' _ \
    '{"tool_name":"Read","agent_id":"a1","agent_type":"pr-reviewer","tool_input":{"file_path":"README.md' \
    "$HOOKS/$hook"
  [ "$status" -eq 2 ] || return 1
  [[ "$output" == *"BLOCKED: $hook cannot read"* ]] || return 1

  # A jq that fails only the one read whose filter contains $FAIL_READ. Each
  # payload is allowed with a working jq, so the refusal comes from that read.
  local stub_directory="$BATS_TEST_TMPDIR/stub" real_jq row payload
  real_jq=$(command -v jq)
  mkdir -p "$stub_directory"
  printf '%s\n' '#!/usr/bin/env bash' \
    'for argument in "$@"; do' \
    '  case "$argument" in *"$FAIL_READ"*) exit 5 ;; esac' \
    'done' \
    "exec \"$real_jq\" \"\$@\"" >"$stub_directory/jq"
  chmod +x "$stub_directory/jq"

  # <failing read>|<tool>|<tool_input>
  for row in 'agent_type|Read|{"file_path":"README.md"}' \
    'pattern|Glob|{"pattern":"src/**/*.ts"}'; do
    payload=$(jq -nc --arg tool "$(cut -d'|' -f2 <<<"$row")" --argjson input "${row##*|}" \
      '{tool_name: $tool, agent_id: "a1", agent_type: "pr-reviewer", tool_input: $input}')

    run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/$hook"
    [ "$status" -eq 0 ] || return 1
    [ -z "$output" ] || return 1

    run env PATH="$stub_directory:$PATH" FAIL_READ="${row%%|*}" \
      bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/$hook"
    echo "failing read ${row%%|*}: status $status, output $output"
    [ "$status" -eq 2 ] || return 1
    [[ "$output" == *"BLOCKED: $hook cannot read"* ]] || return 1
  done
}

# bats test_tags=protected
@test "block-rm-rf.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-rm-rf.sh Bash 'rm -rf /'
}

# bats test_tags=protected
@test "block-sensitive-read.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-sensitive-read.sh Read '.env'
}

# bats test_tags=protected
@test "pr-merge-audit-check.sh refuses a payload it cannot read" {
  assert_refuses_unreadable pr-merge-audit-check.sh Bash 'gh pr merge 1'
}

# bats test_tags=protected
@test "worthiness-presence-check.sh refuses a payload it cannot read" {
  assert_refuses_unreadable worthiness-presence-check.sh Bash 'gh pr merge 1'
}

# bats test_tags=protected
@test "block-eslint-config-edit.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-eslint-config-edit.sh Edit 'eslint.config.js'
}

# bats test_tags=protected
@test "block-git-internals-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-git-internals-write.sh Write '.git/config'
}

# bats test_tags=protected
@test "block-secrets-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-secrets-write.sh Write '.env'
}

# bats test_tags=protected
@test "block-worktree-path-mismatch.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-worktree-path-mismatch.sh Write 'src/index.ts'
}

# bats test_tags=protected
@test "autonomy-gate.sh refuses a payload it cannot read" {
  local payload
  payload=$(unreadable_payload Edit '.claude/settings.json')
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/autonomy-gate.sh"
  [ "$status" -eq 2 ] || return 1
  [[ "$output" == *"BLOCKED: the autonomy gate cannot read this call's hook payload"* ]] || return 1
}

# bats test_tags=protected
@test "block-audit-loop-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-audit-loop-write.sh Write '.gaia/local/audit-loop/x'
}

# bats test_tags=protected
@test "block-manifest-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-manifest-write.sh Write '.gaia/manifest.json'
}

# This hook parses with its own jq, which splits an escaped NUL rather than
# failing on it, so its unreadable payload is a truncated one.
# bats test_tags=protected
@test "block-scheduled-audit-line.sh refuses a payload it cannot read" {
  run bash -c 'printf "%s" "$1" | bash "$2"' _ '{"tool_input":{"prompt":"audit-accept' "$HOOKS/block-scheduled-audit-line.sh"
  [ "$status" -eq 2 ] || return 1
  [[ "$output" == *"BLOCKED: block-scheduled-audit-line.sh could not parse the tool payload"* ]] || return 1
}

# bats test_tags=protected
@test "block-settings-write.sh refuses a payload it cannot read" {
  assert_refuses_unreadable block-settings-write.sh Write '.claude/settings.json'
}

# bats test_tags=protected,whole-tree
@test "every registered blocking PreToolUse hook has a refusal case here" {
  local repository registered_count derived_count hook blocking_count=0 missing=''
  repository=$(dirname "$(dirname "$HOOKS")")
  . "$repository/.gaia/scripts/hook-registration-lib.sh"
  derived_count=$(gaia_pretooluse_hooks "$repository" | grep -c .)
  registered_count=$(jq -r '.hooks.PreToolUse[].hooks[].command' "$repository/.claude/settings.json" | sort -u | grep -c .)
  [ "$derived_count" -eq "$registered_count" ] || return 1
  for hook in $(gaia_pretooluse_hooks "$repository"); do
    gaia_hook_blocks "$HOOKS/$hook" || continue
    blocking_count=$((blocking_count + 1))
    grep -qF "@test \"$hook refuses a payload it cannot read\"" "$BATS_TEST_FILENAME" || missing="$missing $hook"
  done
  [ "$blocking_count" -gt 0 ] || return 1
  echo "blocking hooks with no refusal case:$missing"
  [ -z "$missing" ] || return 1
}

# bats test_tags=protected,whole-tree
@test "an advisory hook exits 0 with no output on a payload it cannot read" {
  local repository hook command payload advisory_count=0
  repository=$(dirname "$(dirname "$HOOKS")")
  . "$repository/.gaia/scripts/hook-registration-lib.sh"
  # Every registered hook, on any event, that sources the shared reader and
  # cannot block.
  for hook in $(jq -r '.hooks[][].hooks[].command' "$repository/.claude/settings.json" |
    grep -oE "$GAIA_HOOK_NAME_RE" | sed -e 's#^\.claude/hooks/##' | sort -u); do
    grep -qE '^[^#]*\. .*hook-payload\.sh' "$HOOKS/$hook" || continue
    gaia_hook_blocks "$HOOKS/$hook" && continue
    advisory_count=$((advisory_count + 1))
    # A command naming the hook's own verb.
    case "$hook" in
      capture-gh-artifact.sh) command='gh pr create' ;;
      classify-git-command.sh) command='git commit -m x' ;;
      debt-sentinel-touch.sh) command='gh issue create' ;;
      issue-claim-release.sh | pr-merge-cost.sh) command='gh pr merge 1' ;;
      *)
        echo "advisory hook with no command here: $hook"
        return 1
        ;;
    esac
    payload=$(unreadable_payload Bash "$command")
    run bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$HOOKS/$hook"
    echo "$hook: status $status, output $output"
    [ "$status" -eq 0 ] || return 1
    [ -z "$output" ] || return 1
  done
  # A short derivation would leave advisory hooks unchecked.
  echo "advisory hooks checked: $advisory_count"
  [ "$advisory_count" -eq 5 ] || return 1
}
