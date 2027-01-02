#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check.sh, the merge gate: it allows
# `gh pr merge <n>` only when the audit driver's record for <n>'s current head
# (as `gh pr view <n>` reports it) exists, parses, says clean and names <n> and
# that head; or when the pull request is out of audit scope or a manifest-only
# chore(deps) bump, bound to the pull request the merge names.
#
# Every case drives the real hook as the harness does: a PreToolUse payload on
# stdin, run from the sandbox repository (helpers/merge-gate-fixture.sh). The
# hook exits 0 either way; a deny prints a permissionDecision deny on stdout,
# an allow prints nothing. pr-merge-audit-check-scope.bats covers which changes
# need no record, pr-merge-audit-check-binding.bats which merge a bypass clears,
# pr-merge-audit-check-path-classes.bats how the path classes are read, and
# pr-merge-audit-check-approval.bats which allowed merge asks the person first. The bypass stamp's POSTs live in bypass-audit-stamp.bats and the fork refusal in cross-repo-refusal.bats.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-cases.sh"
  merge_gate_cases_setup
  SETTINGS_ABSOLUTE_PATH="$MGF_REPO_ROOT/.claude/settings.json"
}

@test "ignores commands that are not gh pr merge" {
  in_scope_pr
  local command_line
  for command_line in 'ls -la' 'gh pr view 12' 'gh pr checks 12 --required' 'git merge --ff-only origin/main'; do
    echo "case: $command_line"
    mgf_run_merge "$command_line"
    assert_allowed
  done
}

# bats test_tags=protected
@test "denies a PR that changes app/ source" {
  in_scope_pr
  mgf_run_merge
  assert_denied
  reason | grep -qF -- "pull request 12 has no audit record for its head" || return 1
  reason | grep -qF -- "gaia audit run --pr 12" || return 1
  reason | grep -qF -- "## Run the audit"
}

# Each row plants records, then names the decision for `gh pr merge 12`.
# stale-head: the record is for the head before the last push.
# github-head: GitHub reports a head other than local HEAD, and only local
# HEAD has a clean record.
row_record() {
  local edit head previous
  head="$(git -C "$REPO" rev-parse HEAD)"
  case "$1" in
    clean) mgf_audit_record 12 clean >/dev/null ;;
    parked) mgf_audit_record 12 parked >/dev/null ;;
    interrupted) mgf_audit_record 12 interrupted >/dev/null ;;
    missing) ;;
    stale-head)
      previous="$(git -C "$REPO" rev-parse HEAD^)"
      mgf_audit_record 12 clean "$previous" >/dev/null
      ;;
    other-pr) mgf_audit_record 12 clean "$head" 31 >/dev/null ;;
    wrong-head-field | no-driver | branch-driver | loop-route)
      mgf_audit_record 12 clean >/dev/null
      previous="$(git -C "$REPO" rev-parse HEAD^)"
      case "$1" in
        wrong-head-field) edit=".head = \"$previous\"" ;;
        no-driver) edit='del(.driver)' ;;
        branch-driver) edit='.driver = "/elsewhere/.claude/worktrees/x/.gaia/cli/gaia"' ;;
        loop-route) edit='.route = "loop"' ;;
      esac
      jq "$edit" "$REPO/.gaia/local/protected/audit/record-${head}.json" > "$BATS_TEST_TMPDIR/edited.json"
      mv "$BATS_TEST_TMPDIR/edited.json" "$REPO/.gaia/local/protected/audit/record-${head}.json"
      ;;
    unparsable)
      mkdir -p "$REPO/.gaia/local/protected/audit"
      printf '{"verdict":"clean","pr":12,' > "$REPO/.gaia/local/protected/audit/record-${head}.json"
      ;;
    not-an-object)
      mkdir -p "$REPO/.gaia/local/protected/audit"
      printf '"clean"\n' > "$REPO/.gaia/local/protected/audit/record-${head}.json"
      ;;
    retargeted)
      # The pull request now targets a branch the audited merge base is not on.
      mgf_audit_record 12 clean >/dev/null
      git -C "$REPO" update-ref refs/remotes/origin/release "$(git -C "$REPO" commit-tree "$(git -C "$REPO" hash-object -w -t tree /dev/null)" -m release)"
      jq -c '.baseRefName = "release"' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json"
      cp "$MGF_STUB_DIRECTORY/numbered-record.json" "$MGF_STUB_DIRECTORY/record.json"
      ;;
    github-head)
      mgf_audit_record 12 clean >/dev/null
      jq -c '.headRefOid = "0123456789abcdef0123456789abcdef01234567"' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json"
      cp "$MGF_STUB_DIRECTORY/numbered-record.json" "$MGF_STUB_DIRECTORY/record.json"
      ;;
  esac
}

RECORD_CASES='clean|allow|
parked|deny|ended parked, not clean: the fix did not converge
interrupted|deny|ended interrupted, not clean
missing|deny|has no audit record for its head
stale-head|deny|An audit of an earlier head does not count
other-pr|deny|names pull request 31, not 12
wrong-head-field|deny|so it does not clear this merge
no-driver|deny|no recorded driver
branch-driver|deny|/elsewhere/.claude/worktrees/x/.gaia/cli/gaia
loop-route|deny|came from the removed `--loop` option
unparsable|deny|does not parse as a record
not-an-object|deny|does not parse as a record
retargeted|deny|is not on its base branch
github-head|deny|has no audit record for its head 0123456789ab'

# bats test_tags=protected
@test "record check: a clean record for the current head allows; parked, interrupted, missing, stale-head, other-PR, mismatched, unparsable and retargeted records deny (case table)" {
  local row expected needle cases=0
  mgf_commit "apps/web/app/w.ts" "export const w = 0"
  in_scope_pr
  cp "$MGF_STUB_DIRECTORY/record.json" "$BATS_TEST_TMPDIR/original-record.json"
  while IFS='|' read -r row expected needle; do
    echo "case: $row"
    cases=$((cases + 1))
    rm -rf "$REPO/.gaia/local/protected/audit" "$MGF_STUB_DIRECTORY/numbered-record.json"
    cp "$BATS_TEST_TMPDIR/original-record.json" "$MGF_STUB_DIRECTORY/record.json"
    row_record "$row"
    mgf_run_merge 'gh pr merge 12 --squash'
    if [ "$expected" = allow ]; then
      assert_allowed || return 1
    else
      assert_denied || return 1
      reason | grep -qF -- "$needle" || { printf 'reason lacks %s: %s\n' "$needle" "$(reason)" >&2; return 1; }
    fi
  done <<<"$RECORD_CASES"
  [ "$cases" -eq "$(grep -c . <<<"$RECORD_CASES")" ]
}

@test "the record is read from the main checkout, never a linked worktree's own store" {
  local worktree
  in_scope_pr
  worktree="$BATS_TEST_TMPDIR/linked"
  git -C "$REPO" worktree add --quiet --detach "$worktree" HEAD
  # The fixture's resolver and its libraries are untracked, so the new tree
  # lacks them, and the gate denies a tree with no resolver.
  mkdir -p "$worktree/.gaia/scripts" "$worktree/.claude/hooks/lib"
  cp -R "$REPO/.gaia/scripts/." "$worktree/.gaia/scripts/"
  cp -R "$REPO/.claude/hooks/lib/." "$worktree/.claude/hooks/lib/"
  mkdir -p "$worktree/.gaia/local/protected/audit"
  cp "$(mgf_audit_record 12 clean)" "$worktree/.gaia/local/protected/audit/"
  rm -rf "$REPO/.gaia/local/protected/audit"
  local payload
  payload="$(jq -n -c '{tool_name: "Bash", tool_input: {command: "gh pr merge 12 --squash"}}')"
  run --separate-stderr bash -c 'cd "$1" && printf %s "$2" | bash "$3"' _ "$worktree" "$payload" "$MGF_HOOK"
  assert_denied || return 1
  mgf_audit_record 12 clean >/dev/null
  run --separate-stderr bash -c 'cd "$1" && printf %s "$2" | bash "$3"' _ "$worktree" "$payload" "$MGF_HOOK"
  assert_allowed
}

@test "an unreadable pull-request head denies closed (case table)" {
  local row
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  cp "$MGF_STUB_DIRECTORY/record.json" "$BATS_TEST_TMPDIR/original-record.json"
  for row in gh-fails empty not-a-sha short-sha; do
    echo "case: $row"
    rm -f "$MGF_STUB_DIRECTORY/pr-view-head-fails" "$MGF_STUB_DIRECTORY/numbered-record.json"
    cp "$BATS_TEST_TMPDIR/original-record.json" "$MGF_STUB_DIRECTORY/record.json"
    # GitHub answers one head per pull request, so the unnumbered and the
    # numbered read both carry the malformed one.
    case "$row" in
      gh-fails) printf 'gh: could not resolve to a PullRequest\n' > "$MGF_STUB_DIRECTORY/pr-view-head-fails" ;;
      empty) jq -c '.headRefOid = ""' "$BATS_TEST_TMPDIR/original-record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json" ;;
      not-a-sha) jq -c '.headRefOid = "0123456789abcdef0123456789abcdef0123456z"' "$BATS_TEST_TMPDIR/original-record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json" ;;
      short-sha) jq -c '.headRefOid = "0123456789abcdef"' "$BATS_TEST_TMPDIR/original-record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json" ;;
    esac
    [ ! -f "$MGF_STUB_DIRECTORY/numbered-record.json" ] || cp "$MGF_STUB_DIRECTORY/numbered-record.json" "$MGF_STUB_DIRECTORY/record.json"
    # A clean record keyed to the malformed head, so only the head check denies.
    case "$row" in
      not-a-sha | short-sha)
        jq -n --arg head "$(jq -r .headRefOid "$MGF_STUB_DIRECTORY/numbered-record.json")" '{pr: 12, head: $head, verdict: "clean"}' \
          > "$REPO/.gaia/local/protected/audit/record-$(jq -r .headRefOid "$MGF_STUB_DIRECTORY/numbered-record.json").json"
        ;;
    esac
    mgf_run_merge 'gh pr merge 12 --squash'
    assert_denied || return 1
    reason | grep -qF -- 'cannot read a full commit sha for the head of pull request 12' || { printf 'reason lacks the head read: %s\n' "$(reason)" >&2; return 1; }
  done
}

# The head read hangs; the gate's per-call bound kills it and the merge
# denies, well inside the hook's registered timeout, rather than outlasting it.
# The bound lives in pr-merge-audit-check-github.sh, and the change-scoped suite
# selector picks this suite for an edit there only because that name is here.
# bats test_tags=protected
@test "a hung gh read is cut off by the per-call bound and denies" {
  local started elapsed
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  : > "$MGF_STUB_DIRECTORY/pr-view-head-hangs"
  export GAIA_AUDIT_GH_DEADLINE_SECONDS=1
  started=$SECONDS
  mgf_run_merge 'gh pr merge 12 --squash'
  elapsed=$((SECONDS - started))
  assert_denied || return 1
  reason | grep -qF -- 'cannot read a full commit sha for the head of pull request 12' || return 1
  # 60s sits far above the hook's own work under parallel load and far below
  # both the stub's 4242s sleep and the hook's registered timeout, so only an
  # uncut hang reaches it.
  [ "$elapsed" -lt 60 ] || { echo "the hung read took ${elapsed}s" >&2; return 1; }
}

# bats test_tags=protected
@test "--auto must name the audited head with --match-head-commit, and a named head must be the audited one (case table)" {
  local head other='0123456789abcdef0123456789abcdef01234567' row expected needle command_line
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  head="$(git -C "$REPO" rev-parse HEAD)"
  while IFS='|' read -r row expected needle; do
    case "$row" in
      auto-unbound) command_line='gh pr merge 12 --auto --squash' ;;
      auto-bound) command_line="gh pr merge 12 --auto --squash --match-head-commit ${head}" ;;
      bound) command_line="gh pr merge 12 --squash --match-head-commit ${head}" ;;
      other-head) command_line="gh pr merge 12 --squash --match-head-commit=${other}" ;;
      auto-equals-unbound) command_line='gh pr merge 12 --auto=true --squash' ;;
      auto-equals-false-unbound) command_line='gh pr merge 12 --auto=false --squash' ;;
      auto-equals-other-head) command_line="gh pr merge 12 --auto=true --squash --match-head-commit ${other}" ;;
      auto-equals-bound) command_line="gh pr merge 12 --auto=true --squash --match-head-commit ${head}" ;;
      match-as-subject) command_line="gh pr merge 12 --auto -t --match-head-commit=${head} --squash" ;;
      match-as-long-subject) command_line="gh pr merge 12 --auto --subject --match-head-commit=${head} --squash" ;;
      match-as-body) command_line="gh pr merge 12 --auto -b --match-head-commit=${head} --squash" ;;
      match-as-long-body) command_line="gh pr merge 12 --auto --body --match-head-commit=${head} --squash" ;;
      match-as-body-file) command_line="gh pr merge 12 --auto -F --match-head-commit=${head} --squash" ;;
      match-as-long-body-file) command_line="gh pr merge 12 --auto --body-file --match-head-commit=${head} --squash" ;;
      match-as-author-email) command_line="gh pr merge 12 --auto -A --match-head-commit=${head} --squash" ;;
      match-as-long-author-email) command_line="gh pr merge 12 --auto --author-email --match-head-commit=${head} --squash" ;;
      subject-names-head-flag-names-other) command_line="gh pr merge 12 --squash -t --match-head-commit=${head} --match-head-commit ${other}" ;;
      subject-names-other-flag-names-head) command_line="gh pr merge 12 --auto --squash -t --match-head-commit=${other} --match-head-commit ${head}" ;;
    esac
    echo "case: $row"
    mgf_run_merge "$command_line"
    if [ "$expected" = allow ]; then
      assert_allowed || return 1
    else
      assert_denied || return 1
      reason | grep -qF -- "$needle" || { printf 'reason lacks %s: %s\n' "$needle" "$(reason)" >&2; return 1; }
    fi
  done <<'CASES'
auto-unbound|deny|must name the audited head
auto-bound|allow|
bound|allow|
other-head|deny|does not clear this merge
auto-equals-unbound|deny|must name the audited head
auto-equals-false-unbound|deny|must name the audited head
auto-equals-other-head|deny|does not clear this merge
auto-equals-bound|allow|
match-as-subject|deny|must name the audited head
match-as-long-subject|deny|must name the audited head
match-as-body|deny|must name the audited head
match-as-long-body|deny|must name the audited head
match-as-body-file|deny|must name the audited head
match-as-long-body-file|deny|must name the audited head
match-as-author-email|deny|must name the audited head
match-as-long-author-email|deny|must name the audited head
subject-names-head-flag-names-other|deny|does not clear this merge
subject-names-other-flag-names-head|allow|
CASES
}

@test "a merge naming no number checks the current branch's pull request; a number checks that pull request's own record" {
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge 'gh pr merge --squash'
  assert_allowed || return 1

  echo "case: another number reads that pull request's head and finds no record for it"
  jq -c '.number = 31 | .headRefOid = "0123456789abcdef0123456789abcdef01234567"' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json"
  mgf_run_merge 'gh pr merge 31 --squash'
  assert_denied || return 1
  reason | grep -qF -- 'pull request 31 has no audit record' || return 1

  echo "case: that pull request's own clean record clears it"
  mgf_audit_record 31 clean 0123456789abcdef0123456789abcdef01234567 >/dev/null
  mgf_run_merge 'gh pr merge 31 --squash'
  assert_allowed
}

# Each extra gh read spends more of the gate's time limit, and running out of it
# refuses the merge.
@test "the record check reuses the head the pull-request record already read for the same number" {
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  : > "$MGF_GH_LOG"
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_allowed || return 1
  grep -q -- '^pr view --json .*headRefOid' "$MGF_GH_LOG" || return 1
  grep -qE -- '^pr view 12 .*headRefOid' "$MGF_GH_LOG" && return 1
  true
}

@test "a merge the gate cannot read exactly denies even with a clean record (case table)" {
  local command_line
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  while IFS= read -r command_line; do
    echo "case: $command_line"
    mgf_run_merge "$command_line"
    assert_denied || return 1
  done <<'CASES'
gh pr merge feature --squash
gh pr merge https://github.com/test-owner/test-repo/pull/12 --squash
gh pr merge 12 --squash --subject "a quoted subject"
gh pr merge 12 --squash; echo done
gh pr merge 12 --squash $(echo 31)
CASES
}

# Every allow is a silent exit 0: an explicit allow would short-circuit the
# permission system for every merge this gate sees.
@test "the gate emits no permissionDecision allow at all" {
  local gate_file checked=0
  for gate_file in "$MGF_HOOK" "${MGF_HOOK%.sh}"-*.sh; do
    [ -f "$gate_file" ] || continue
    checked=$((checked + 1))
    grep -qE -- 'permissionDecision"?[[:space:]]*:[[:space:]]*\\?"allow' "$gate_file" && { echo "$gate_file emits an allow" >&2; return 1; }
  done
  [ "$checked" -gt 1 ]
}

# The repo-scope verdict covers the whole tool call: a foreign command or a
# cd that may not move the merge never carries a home merge past the gate.
@test "a foreign command or cd in the same call never exempts a home merge (case table)" {
  local other command_line cases=0
  in_scope_pr
  git -C "$REPO" remote set-url origin https://github.com/gaia-react/gaia.git
  other="$BATS_TEST_TMPDIR/other-repository"
  git init --quiet --initial-branch=main "$other"
  for command_line in \
    'gh pr merge 5 -R other-org/other-repo && gh pr merge 12 --squash' \
    'gh pr merge 5 -R other-org/other-repo; gh pr merge 12 --squash' \
    'gh pr view 5 -R other-org/other-repo && gh pr merge 12 --squash' \
    "$(printf '(\ncd %s\n)\ngh pr merge 12 --squash' "$other")" \
    "$(printf 'false && # c\ncd %s\ngh pr merge 12 --squash' "$other")"; do
    echo "case: $command_line"
    cases=$((cases + 1))
    mgf_run_merge "$command_line"
    assert_denied || return 1
  done
  [ "$cases" -eq 5 ]
}

# Which shapes reach the gate. A merge the shell may run arms and denies (PR 12
# has no record); a merge that is provably data, or no merge at all, never arms.
@test "arming: which command shapes reach the gate (case table)" {
  local index cases=0
  local -a commands expected
  in_scope_pr
  commands=(
    $'gh pr merge 12 --squash\nEOF\n'
    $'echo hi\ngh pr merge 12 --squash\n'
    $'gh pr create --title t --body "$(cat <<EOF\nSee `gh pr merge 12 --squash`.\nEOF\n)"'
    $'gh pr create --title t --body "$(cat <<\'EOF\'\nSee `gh pr merge 12 --squash`.\nEOF\n)"'
    $'gh pr comment 5 --body \'see `gh pr merge 12 --squash`\''
    $'cat > f.txt <<EOF\ngh pr merge 12 --squash\nEOF\n'"'x'"
    'git merge --ff-only origin/main'
  )
  expected=(deny deny deny allow allow allow allow)
  [ "${#commands[@]}" -eq "${#expected[@]}" ]
  for index in "${!commands[@]}"; do
    echo "case $index: ${commands[$index]}"
    cases=$((cases + 1))
    mgf_run_merge "${commands[$index]}"
    if [ "${expected[$index]}" = allow ]; then
      assert_allowed || return 1
    else
      assert_denied || return 1
    fi
  done
  [ "$cases" -eq "${#expected[@]}" ]
}

# The payload reader is loaded before the gate knows whether the call is a
# merge, so its absence blocks loudly (exit 2) rather than reading no command.
@test "a missing payload reader blocks a merge with exit 2, naming the library" {
  stage_hooks_copy "$BATS_TEST_TMPDIR/staged-reader"
  rm -f "$BATS_TEST_TMPDIR/staged-reader/.claude/hooks/lib/hook-payload.sh"
  in_scope_pr
  mgf_run_merge 'gh pr merge 12 --squash' "$BATS_TEST_TMPDIR/staged-reader/.claude/hooks/pr-merge-audit-check.sh"
  [ "$status" -eq 2 ]
  grep -qF -- 'BLOCKED: pr-merge-audit-check.sh cannot load lib/hook-payload.sh' <<<"$stderr"
}

@test "a --repo or -R naming another repository exits before the gate; this repository is still gated" {
  in_scope_pr
  git -C "$REPO" remote set-url origin https://github.com/gaia-react/gaia.git
  mgf_run_merge 'gh pr merge 5 -R other-org/other-repo --squash'
  assert_allowed || return 1
  mgf_run_merge 'gh pr merge 5 -R other-org/other-repo && gh pr merge 12 --squash'
  assert_denied || return 1
  mgf_run_merge 'gh pr merge 12 --repo gaia-react/gaia --squash'
  assert_denied
}

@test "arming: a heredoc body citing a merge is data; a merge after a separator arms and says it may only be cited" {
  in_scope_pr
  mgf_run_merge $'cat > f.txt <<EOF\ngh pr merge 12 --squash\nEOF\n'
  assert_allowed || return 1
  mgf_run_merge '# gh pr merge 12 --squash'
  assert_allowed || return 1
  mgf_run_merge 'echo x; gh pr merge 12 --squash'
  assert_denied || return 1
  reason | grep -qF 'cannot tell a merge the shell runs from one only cited' || return 1
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_denied || return 1
  reason | grep -qF 'cannot tell a merge the shell runs from one only cited' && return 1
  true
}

@test "arming: a large non-merge command does not pay an unbounded scan" {
  # The arming scan's cost grows faster than its input and every `gh` call
  # reaches it, so an unbounded scan stalls ordinary Bash calls (about 40s at
  # 128KB against about 100ms bounded). At 256KB an unbounded scan costs more
  # than twice that while a bounded one stays near a second, so a 30s ceiling sits far
  # above the bounded run under the verify runner's or CI's parallel load and
  # far below the unbounded one. The command starts `gh ` so the pre-filter
  # admits it and it pays the scan, and word 1 is not `pr`, so it never arms.
  # The command reaches the hook through files: Linux caps one argument at
  # 128KB.
  local command_file payload_file start elapsed
  command_file="$BATS_TEST_TMPDIR/large-command.txt"
  payload_file="$BATS_TEST_TMPDIR/large-payload.json"
  printf 'gh %s' "$(head -c 262144 < /dev/zero | tr '\0' 'x')" > "$command_file"
  jq -n --rawfile command_line "$command_file" '{tool_name: "Bash", tool_input: {command: $command_line}}' > "$payload_file"
  start=$SECONDS
  run bash -c 'cd "$1" && bash "$3" < "$2"' _ "$REPO" "$payload_file" "$MGF_HOOK"
  elapsed=$(( SECONDS - start ))
  [ "$status" -eq 0 ]
  [ "$elapsed" -lt 30 ]
}

@test "a non-arming Bash payload spawns exactly one jq process" {
  local shim_directory spawn_log real_jq payload
  shim_directory="$BATS_TEST_TMPDIR/jq-shim"
  spawn_log="$BATS_TEST_TMPDIR/jq-spawns"
  real_jq=$(command -v jq)
  mkdir -p "$shim_directory"
  printf '#!/bin/sh\nprintf x >>"%s"\nexec "%s" "$@"\n' "$spawn_log" "$real_jq" >"$shim_directory/jq"
  chmod +x "$shim_directory/jq"
  : >"$spawn_log"
  payload=$(jq -nc '{tool_name: "Bash", tool_input: {command: "ls -la"}}')
  run env PATH="$shim_directory:$PATH" bash -c 'cd "$1" && printf %s "$2" | bash "$3"' _ "$BATS_TEST_TMPDIR" "$payload" "$MGF_HOOK"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ "$(wc -c <"$spawn_log" | tr -d ' ')" -eq 1 ]
}

# Every test above invokes the hook by path, so all of them stay green on a
# registration that no longer names it. This one reads the file that decides
# which tool calls reach the hook.
@test "the hook is registered in settings.json on the Bash|Monitor matcher" {
  hook_registered "$SETTINGS_ABSOLUTE_PATH" '.hooks.PreToolUse[] | select(.matcher == "Bash|Monitor")' pr-merge-audit-check.sh
}

# stage_hooks_copy <root>: the hooks directory under <root>/.claude/hooks,
# beside the scripts the gate loads from <root>/.gaia/scripts.
stage_hooks_copy() {
  mkdir -p "$1/.claude" "$1/.gaia/scripts"
  cp -R "$MGF_REPO_ROOT/.claude/hooks" "$1/.claude/hooks"
  cp "$MGF_REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$MGF_REPO_ROOT/.gaia/scripts/main-root-lib.sh" \
    "$MGF_REPO_ROOT/.gaia/scripts/main-only-lib.sh" "$1/.gaia/scripts/"
}

@test "a missing gate library denies the merge by name (case table)" {
  local library stage
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  # Positive control: the full staged copy allows the cleared merge.
  stage_hooks_copy "$BATS_TEST_TMPDIR/staged-control"
  mgf_run_merge 'gh pr merge 12 --squash' "$BATS_TEST_TMPDIR/staged-control/.claude/hooks/pr-merge-audit-check.sh"
  assert_allowed || return 1
  for library in audit-scope.sh audit-scope-wiki.sh audit-scope-owners.sh audit-base-provenance.sh repo-scope.sh repo-scope-segment.sh repo-scope-scan.sh repo-scope-home.sh safe-read.sh cross-repo-refusal.sh audit-bypass-stamp.sh audit-exempt.sh verb-arming.sh main-root-lib.sh main-only-lib.sh; do
    echo "case: $library"
    stage="$BATS_TEST_TMPDIR/staged-$library"
    stage_hooks_copy "$stage"
    case "$library" in
      main-*) rm "$stage/.gaia/scripts/$library" ;;
      *) rm "$stage/.claude/hooks/lib/$library" ;;
    esac
    mgf_run_merge 'gh pr merge 12 --squash' "$stage/.claude/hooks/pr-merge-audit-check.sh"
    assert_denied || return 1
    reason | grep -qF -- "$library" || return 1
  done
}

# bats test_tags=whole-tree
@test "a missing or cut-short gate sibling denies the merge, never allows it" {
  local sibling_file sibling_name scratch_hooks checked=0
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  for sibling_file in "$MGF_REPO_ROOT"/.claude/hooks/pr-merge-audit-check-*.sh; do
    [ -f "$sibling_file" ] || continue
    sibling_name="${sibling_file##*/}"
    rm -rf "$BATS_TEST_TMPDIR/sibling-root"
    stage_hooks_copy "$BATS_TEST_TMPDIR/sibling-root"
    scratch_hooks="$BATS_TEST_TMPDIR/sibling-root/.claude/hooks"
    # Positive control: the full copy allows, so a deny below is the sibling's.
    mgf_run_merge 'gh pr merge 12 --squash' "$scratch_hooks/pr-merge-audit-check.sh"
    assert_allowed || return 1
    # Cut short to its header: it defines nothing and decides nothing.
    head -n 10 "$sibling_file" > "$scratch_hooks/$sibling_name"
    mgf_run_merge 'gh pr merge 12 --squash' "$scratch_hooks/pr-merge-audit-check.sh"
    assert_denied || { printf '%s cut short: no deny\n' "$sibling_name" >&2; return 1; }
    reason | grep -qF "cannot load the gate sibling" || return 1
    rm -f "$scratch_hooks/$sibling_name"
    mgf_run_merge 'gh pr merge 12 --squash' "$scratch_hooks/pr-merge-audit-check.sh"
    assert_denied || { printf '%s missing: no deny\n' "$sibling_name" >&2; return 1; }
    reason | grep -qF "$sibling_name': it is missing" || return 1
    checked=$((checked + 1))
  done
  # Every sibling the loader names, and the unattended sibling it sources
  # first, was exercised.
  [ "$checked" -eq "$(( $(grep -cE '^  [a-z]+:[a-z_]*$' "$MGF_HOOK") + $(grep -cF '/pr-merge-audit-check-unattended.sh"' "$MGF_HOOK") ))" ]
}

# --- unattended runs: the autonomy switch's may_merge ---------------------------

# write_switch <may_merge> [expires-offset-seconds] [raw-json]: the autonomy
# switch for $REPO; a raw JSON argument replaces the whole file.
write_switch() {
  mkdir -p "$REPO/.gaia/local/protected"
  if [ -n "${3-}" ]; then
    printf '%s\n' "$3" > "$REPO/.gaia/local/protected/autonomy.json"
    return 0
  fi
  jq -n -c --argjson may_merge "$1" --argjson offset "${2:-3600}" \
    '{enabled: true, expires_at: (now + $offset | floor | todate), may_merge: $may_merge}' \
    > "$REPO/.gaia/local/protected/autonomy.json"
}

# merge_log_lines: the decision log's line count, 0 when absent.
merge_log_lines() {
  local log="$REPO/.gaia/local/protected/autonomy-log.jsonl"
  if [ -f "$log" ]; then wc -l < "$log" | tr -d ' '; else printf '0\n'; fi
}

# bats test_tags=protected
@test "unattended: with may_merge false every merge the gate arms on is denied with the park command, cleared or not" {
  local command_line
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_allowed || return 1
  write_switch false
  for command_line in 'gh pr merge 12 --squash --delete-branch' 'gh pr merge 12 --auto --squash' \
    'gh pr merge --squash --match-head-commit 0123456789abcdef0123456789abcdef01234567 12' 'gh pr merge -R someone/elsewhere 7 --squash'; do
    echo "case: $command_line"
    mgf_run_merge "$command_line"
    assert_denied || return 1
    reason | grep -qF -- 'with may_merge false: only a human merges this PR' || return 1
    reason | grep -qF -- "autonomy-park.sh --reason merge-ready --pr <n> --root" || return 1
  done
  [ "$(merge_log_lines)" -eq 0 ]
}

# bats test_tags=protected
@test "unattended: with may_merge true the clearance check decides, an allowed merge is logged first, and a failed log denies" {
  write_switch true
  in_scope_pr
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_denied || return 1
  reason | grep -qF -- 'only a human merges this PR' && return 1
  [ "$(merge_log_lines)" -eq 0 ]
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge "gh pr merge 12 --auto --squash --match-head-commit $(git -C "$REPO" rev-parse HEAD)"
  assert_allowed || return 1
  [ "$(merge_log_lines)" -eq 1 ]
  [ "$(jq -r '.header' "$REPO/.gaia/local/protected/autonomy-log.jsonl")" = 'Unattended merge' ]
  jq -r '.option' "$REPO/.gaia/local/protected/autonomy-log.jsonl" | grep -qF -- 'gh pr merge 12 --auto --squash'
  echo "case: a decision log that cannot be appended turns the allow into a deny"
  rm -f "$REPO/.gaia/local/protected/autonomy-log.jsonl"
  ln -s "$BATS_TEST_TMPDIR/elsewhere.jsonl" "$REPO/.gaia/local/protected/autonomy-log.jsonl"
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_denied || return 1
  reason | grep -qF -- 'cannot append it to the decision log' || return 1
  [ ! -e "$BATS_TEST_TMPDIR/elsewhere.jsonl" ]
}

# bats test_tags=protected
@test "unattended: a sub-agent's merge is refused as the main thread's is, and told to report instead of parking" {
  local agent
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  write_switch false
  for agent in '{"agent_id": "a1b2c3", "agent_type": "general-purpose"}' '{"agent_id": 5}'; do
    echo "case: $agent"
    HOOK_AGENT=$agent mgf_run_merge 'gh pr merge 12 --squash'
    assert_denied || return 1
    reason | grep -qF -- 'with may_merge false: only a human merges this PR' || return 1
    if [ "$agent" = '{"agent_id": 5}' ]; then
      reason | grep -qF -- 'autonomy-park.sh --reason merge-ready --pr <n> --root' || return 1
    else
      reason | grep -qF -- 'report to the agent that started you' || return 1
      reason | grep -qF -- 'autonomy-park.sh' && return 1
    fi
  done
  echo "case: a decision log that cannot be appended"
  write_switch true
  ln -s "$BATS_TEST_TMPDIR/elsewhere.jsonl" "$REPO/.gaia/local/protected/autonomy-log.jsonl"
  HOOK_AGENT='{"agent_id": "a1b2c3"}' mgf_run_merge 'gh pr merge 12 --squash'
  assert_denied || return 1
  reason | grep -qF -- 'cannot append it to the decision log' || return 1
  reason | grep -qF -- 'report to the agent that started you' || return 1
  reason | grep -qF -- 'autonomy-park.sh' && return 1
  true
}

# The question gate's merge arm parks only a recommended label whose first
# word is Merge; an "Apply ..." option whose path ends in a merge is taken. The
# merge gate is the enforcement point: with may_merge false the merge parks.
# bats test_tags=protected
@test "unattended: a taken non-Merge option whose path ends in a merge parks at the merge gate with may_merge false" {
  local gate_hook question_payload gate_copy="$BATS_TEST_TMPDIR/gate-copy"
  # The gate finds the switch from its own path, so it runs from a copy whose
  # .gaia/local is the fixture's.
  mkdir -p "$gate_copy/.claude" "$gate_copy/.gaia"
  cp -R "$MGF_REPO_ROOT/.claude/hooks" "$gate_copy/.claude/hooks"
  cp -R "$MGF_REPO_ROOT/.gaia/scripts" "$gate_copy/.gaia/scripts"
  cp "$MGF_REPO_ROOT"/.gaia/autonomy-*.json "$gate_copy/.gaia/"
  ln -s "$REPO/.gaia/local" "$gate_copy/.gaia/local"
  gate_hook="$gate_copy/.claude/hooks/autonomy-gate.sh"
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  # Positive control: attended, the cleared merge is allowed.
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_allowed || return 1
  write_switch false
  question_payload=$(jq -nc --arg cwd "$REPO" '{session_id: "s1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "AskUserQuestion",
    tool_input: {questions: [{question: "Apply the fixes, then merge the pull request?", header: "Finish", multiSelect: false,
      options: [{label: "Apply and finish (Recommended)", description: "applies the fixes, then runs gh pr merge"}, {label: "Hold", description: "stops"}]}]}}')
  invoke_hook_in "$REPO" "$question_payload" "$gate_hook"
  assert_denied_by_json
  reason | grep -qF -- "Take 'Apply and finish (Recommended)' for 'Finish'" || return 1
  reason | grep -qF -- 'autonomy-park.sh' && return 1
  [ "$(merge_log_lines)" -eq 1 ]
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_denied || return 1
  reason | grep -qF -- 'autonomy-park.sh --reason merge-ready --pr <n> --root' || return 1
  [ "$(merge_log_lines)" -eq 1 ]
  [ "$(jq -r '.header' "$REPO/.gaia/local/protected/autonomy-log.jsonl")" = 'Finish' ]
}

@test "unattended: a missing, expired or malformed switch leaves the gate exactly as attended" {
  local row
  in_scope_pr
  for row in missing expired malformed; do
    echo "case: $row"
    rm -rf "$REPO/.gaia/local/protected/autonomy.json" "$REPO/.gaia/local/protected/audit"
    case "$row" in
      missing) ;;
      expired) write_switch false -60 ;;
      malformed) write_switch false 3600 '{"enabled":true,"expires_at":"soon","may_merge":false}' ;;
    esac
    mgf_run_merge 'gh pr merge 12 --squash'
    assert_denied || return 1
    reason | grep -qF -- 'only a human merges this PR' && return 1
    mgf_audit_record 12 clean >/dev/null
    mgf_run_merge 'gh pr merge 12 --squash'
    assert_allowed || return 1
  done
  [ "$(merge_log_lines)" -eq 0 ]
}

# bats test_tags=protected
@test "a merge split over two lines after another command is held like its one-line form" {
  in_scope_pr
  local command_line
  for command_line in 'true && gh pr merge 12' $'true && gh pr \\\nmerge 12'; do
    echo "case: $command_line"
    mgf_run_merge "$command_line"
    assert_denied
  done
}
