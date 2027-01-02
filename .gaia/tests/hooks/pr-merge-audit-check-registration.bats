#!/usr/bin/env bats
#
# The registration of the merge check, .claude/hooks/pr-merge-audit-check.sh, as
# the settings files hold it: when the check gives no answer, a call is refused
# only when its command or description holds the words `gh pr merge`, with or
# without flags between them. What the check decides when it does answer:
# pr-merge-audit-check.bats.
#
# A check that outlasts its time limit is Claude Code's own decision, which no
# test here can reach. `"onFailure": "block"` makes Claude Code refuse the call
# then, so its presence is asserted instead.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  CHECKOUT="$BATS_TEST_TMPDIR/checkout"
  SCRIPT="$CHECKOUT/.claude/hooks/pr-merge-audit-check.sh"
  mkdir -p "$CHECKOUT/.claude/hooks"
  git -C "$CHECKOUT" init -q
  SETTINGS_FILES=("$REPO_ROOT/.claude/settings.json" "$REPO_ROOT/apps/web/.claude/settings.json")
}

# registration <settings file>: the one entry that runs the merge check.
registration() {
  jq -ce '[.hooks.PreToolUse[].hooks[] | select(.command | contains("/pr-merge-audit-check.sh\""))]
    | if length == 1 then .[0] else error("\(length) registrations of the merge check") end' "$1"
}

# payload <command>: the input Claude Code 2.1.358 hands a PreToolUse hook, its
# fields in the order captured from a session. The folders name gh, pr and merge,
# and only the tool input may count.
payload() {
  jq -nc --arg command "$1" --arg description "${2:-x}" '{
    session_id: "1d8848ab-4afc-4bd0-8d43-3f6bb3e87937",
    transcript_path: "/home/dev/.claude/projects/-home-dev-gh-pr-merge/1d8848ab-4afc-4bd0-8d43-3f6bb3e87937.jsonl",
    cwd: "/home/dev/gh-pr-merge",
    prompt_id: "9f755d22-876e-4300-a1ab-01389319fe46",
    permission_mode: "default",
    effort: {level: "medium"},
    model: "claude-opus-5-6",
    context_window: {context_window_size: 1000000},
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: {command: $command, description: $description},
    tool_use_id: "toolu_01"
  }'
}

# plant <state>: the merge check's script, in one of the states it can fail in.
plant() {
  rm -f "$SCRIPT"
  case "$1" in
    missing) return 0 ;;
    killed) printf '#!/bin/sh\ncat >/dev/null\nkill -KILL $$\n' >"$SCRIPT" ;;
    killed-unread) printf '#!/bin/sh\nkill -KILL $$\n' >"$SCRIPT" ;;
    crashed) printf '#!/bin/sh\ncat >/dev/null\nexit 1\n' >"$SCRIPT" ;;
    not-executable) printf '#!/bin/sh\nexit 0\n' >"$SCRIPT"; return 0 ;;
  esac
  chmod +x "$SCRIPT"
}

# run_registered <command> <payload>: as Claude Code runs it, from inside the checkout.
run_registered() {
  STATUS=0
  OUT=$(cd "$CHECKOUT" && printf '%s' "$2" | sh -c "$1" 2>&1) || STATUS=$?
}

# bats test_tags=protected
@test "with no answer from the merge check, a merge is refused with the reason and any other command runs (case table)" {
  local file command state call
  for file in "${SETTINGS_FILES[@]}"; do
    command="$(registration "$file" | jq -r .command)"
    [ -n "$command" ] || return 1
    for state in missing not-executable crashed killed killed-unread; do
      plant "$state"
      # shellcheck disable=SC2016 # the command text holds the expansions
      for call in 'gh pr merge 12' \
        'gh pr merge' \
        'cd app && gh pr merge 12 --squash' \
        $'gh \\\n  pr merge 12' \
        $'ls\ngh pr merge 12' \
        $'gh\tpr\tmerge 12' \
        '"gh" "pr" "merge" 12' \
        '/opt/homebrew/bin/gh pr merge 12' \
        '(gh pr merge 12)' \
        $'gh pr \\\nmerge 12' \
        'x=$(gh pr merge 12)' \
        $'gh pr merge\nls' \
        'gh -R o/r pr merge 5' \
        'gh --repo o/r pr merge 5' \
        'gh pr -R o/r merge 5' \
        'gh --repo=o/r pr merge 5' \
        'gh -R "o/r" pr merge 5' \
        $'gh pr --repo o/r \\\n  merge 5' \
        'gh -R o/r pr --repo o/r merge 5' \
        'GH_TOKEN=x gh pr merge 5'; do
        run_registered "$command" "$(payload "$call")"
        [ "$STATUS" -eq 2 ] || { echo "FAIL $file, $state [$call]: exit $STATUS: $OUT"; return 1; }
        grep -qF 'BLOCKED: the merge check' <<<"$OUT" || { echo "FAIL $file, $state [$call]: no reason: $OUT"; return 1; }
        grep -qF 'Run the same merge once more' <<<"$OUT" || { echo "FAIL $file, $state [$call]: no next step: $OUT"; return 1; }
      done
      # shellcheck disable=SC2016 # the command text holds the expansions
      for call in 'x@ls' \
        'x@gh pr view 12 --json mergeable' \
        'Push through the branch to prepare the merge@git push' \
        'Show commits through the previous merge@git log --oneline -5' \
        'x@git commit -m "fix: high priority merge bug"' \
        'x@git merge main' \
        'x@gh pr checks 12 && git merge main' \
        'x@bash .gaia/scripts/pr-wait-merge.sh --pr 12' \
        'x@gh pr list --search merge' \
        'x@gh pr view 12 --json state,mergeCommit' \
        'x@gh pr list -R o/r --search merge' \
        'x@ls /home/dev/gh-pr-merge' \
        'x@gh pr diff 12 | grep merge' \
        'x@echo $(date) $HOME `pwd`'; do
        run_registered "$command" "$(payload "${call#*@}" "${call%%@*}")"
        [ "$STATUS" -eq 0 ] || { echo "FAIL $file, $state [$call]: exit $STATUS: $OUT"; return 1; }
      done
    done
  done
}

# bats test_tags=protected
@test "the merge check's own answer comes through, and it reads the input unchanged" {
  local file command code input
  # shellcheck disable=SC2016 # the command text holds the expansions
  input="$(payload 'gh pr merge 12 --body "100% \n $HOME `x`"')"
  for file in "${SETTINGS_FILES[@]}"; do
    command="$(registration "$file" | jq -r .command)"
    [ -n "$command" ] || return 1
    for code in 0 2; do
      rm -f "$SCRIPT"
      printf '#!/bin/sh\ncat\nexit %s\n' "$code" >"$SCRIPT"
      chmod +x "$SCRIPT"
      run_registered "$command" "$input"
      [ "$STATUS" -eq "$code" ] && [ "$OUT" = "$input" ] || { echo "FAIL $file: exit $STATUS for $code: $OUT"; return 1; }
    done
  done
}

@test "the registration tells Claude Code to refuse the call when the merge check outlasts its time limit" {
  local file
  for file in "${SETTINGS_FILES[@]}"; do
    registration "$file" | jq -e '.onFailure == "block"' >/dev/null || { echo "FAIL $file"; return 1; }
  done
}
