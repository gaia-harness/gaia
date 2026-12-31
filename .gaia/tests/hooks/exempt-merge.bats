#!/usr/bin/env bats
# gaia-line-limit: exempt until this file is split
#
# A pull request that changes only comments, docs or class names merges with no
# audit record, no review and no worthiness verdict. Both hooks that gate the
# merge ask the main checkout's bundle: the merge gate
# (.claude/hooks/pr-merge-audit-check.sh) and the worthiness gate
# (.claude/hooks/worthiness-presence-check.sh), through
# .claude/hooks/lib/audit-exempt.sh.
#
# `gaia wiki chain finish` merges outside those hooks, so its review gate
# (.gaia/scripts/pr-review-gate.sh check) asks the same library.
#
# Also here, since they need the same two hooks: what each does when it breaks
# before it can refuse.
#
# What `gaia audit exempt` accepts is its own suite's. A stub bundle stands in
# for its answer here, except in the cases that call `edit_test_on_branch`, where
# this checkout's real one shows that the hooks and the command agree on arguments and output.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/exempt-merge.bats < /dev/null

# bats file_tags=installed-dependencies

bats_require_minimum_version 1.5.0

TEST_PATH="apps/web/app/components/Foo/tests/index.test.tsx"

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/package-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/bypass-post-assertions.sh"
  . "$BATS_TEST_DIRNAME/helpers/require-node-typescript.sh"
  mgf_init
  require_node_typescript "$MGF_REPO_ROOT"
  write_builtin_descriptor "$REPO"
  WORTHINESS_HOOK="$MGF_REPO_ROOT/.claude/hooks/worthiness-presence-check.sh"
}

EXEMPT_DESCRIPTION='skipped: comments, docs or class names only'

# exempt_pull_request [<answer>]: an unreviewed app change, with the main
# checkout's bundle giving <answer> (exempt when absent).
exempt_pull_request() {
  mgf_commit "apps/web/app/x.ts" "// a comment"
  MGF_PLANT_REVIEW='' mgf_record 12 false "docs: comment" "apps/web/app/x.ts"
  plant_exempt_bundle "$REPO" "${1:-exempt}"
}

# expected_call: how a hook has to ask about the merge base and HEAD of $REPO.
expected_call() {
  printf 'audit exempt --root %s --base %s --head %s' "$(cd "$REPO" && pwd -P)" \
    "$(git -C "$REPO" merge-base HEAD origin/main)" "$(git -C "$REPO" rev-parse HEAD)"
}

deny_reason() {
  jq -r '.hookSpecificOutput | select(.permissionDecision == "deny") | .permissionDecisionReason' <<<"$output"
}

@test "an exempt pull request is allowed with no review and stamped once, the main checkout's bundle having been asked about the merge base and HEAD" {
  exempt_pull_request
  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  assert_one_post "$EXEMPT_DESCRIPTION"
  [ "$(cat "$REPO/.gaia/cli/calls.log")" = "$(expected_call)" ]
}

@test "an exempt pull request is cleared when the label resolver is missing" {
  exempt_pull_request
  rm "$REPO/.gaia/scripts/resolve-audit-members.sh"
  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  assert_one_post "$EXEMPT_DESCRIPTION"
}

# bats test_tags=protected
@test "where GitHub offers no required checks, an exempt pull request is held while a CI job is pending or failed, and stamped once it passed" {
  exempt_pull_request
  local state
  for state in pending fail; do
    mgf_on_a_free_plan "$state"
    mgf_run_merge "gh pr merge 12 --squash"
    grep -qF -- 'could not confirm that its CI lets it merge' <<<"$(deny_reason)" || { echo "case $state: $output"; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "case $state: a status was posted"; return 1; }
  done
  mgf_on_a_free_plan pass
  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  assert_one_post "$EXEMPT_DESCRIPTION"
}

# bats test_tags=protected
@test "any answer but a proof for this very head leaves the merge denied for its missing audit record, with no POST (case table)" {
  local answer
  for answer in not-exempt exempt-with-exit-1 unknown-command another-head silent no-bundle; do
    row_fixture "$answer" || { echo "case $answer: fixture failed"; return 1; }
    if [ "$answer" = no-bundle ]; then
      exempt_pull_request && rm "$REPO/.gaia/cli/gaia"
    else
      exempt_pull_request "$answer"
    fi
    mgf_run_merge "gh pr merge 12 --squash"
    grep -qF -- 'has no audit record for its head' <<<"$(deny_reason)" || { echo "case $answer: $output"; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "case $answer: a status was posted"; return 1; }
    # Non-vacuity: every planted bundle was asked.
    [ "$answer" = no-bundle ] || [ -s "$REPO/.gaia/cli/calls.log" ] || { echo "case $answer: the bundle was never asked"; return 1; }
  done
}

# Columns: state, what the deny has to say.
EXEMPT_DENY_CASES='parked-audit|a bypass does not override that verdict
another-pull-request|it changes only comments, docs or class names
another-pull-request-no-resolver|it changes only comments, docs or class names
unpushed-commit|not local HEAD
unpushed-commit-no-resolver|not local HEAD
auto-names-no-head|must name the head this bypass cleared'

# bats test_tags=protected
@test "an exempt pull request is still denied, with no POST, when its audit parked or the merge is not bound to the proven head (case table)" {
  local state expected cases=0 merge
  while IFS='|' read -r state expected; do
    cases=$((cases + 1))
    row_fixture "$state" || { echo "case $state: fixture failed"; return 1; }
    exempt_pull_request
    merge="gh pr merge 12 --squash"
    case "$state" in
      parked-audit) mgf_audit_record 12 parked >/dev/null ;;
      another-pull-request*) merge="gh pr merge 99 --squash" ;;
      unpushed-commit*) mgf_commit "apps/web/app/y.ts" "// unpushed" ;;
      auto-names-no-head) merge="gh pr merge 12 --auto --squash" ;;
    esac
    case "$state" in *-no-resolver) rm "$REPO/.gaia/scripts/resolve-audit-members.sh" ;; esac
    # The planted bundle answers exempt for whatever head it is asked about.
    mgf_run_merge "$merge"
    grep -qF -- "$expected" <<<"$(deny_reason)" || { echo "case $state: $output"; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "case $state: a status was posted"; return 1; }
  done <<<"$EXEMPT_DENY_CASES"
  [ "$cases" -gt 0 ] && [ "$cases" -eq "$(grep -c . <<<"$EXEMPT_DENY_CASES")" ]
}

# fail_tool <tool> <arguments pattern> <which>: put a <tool> first on PATH that
# fails on calls whose arguments match <pattern>: every one, or only the first.
fail_tool() {
  local directory="$BATS_TEST_TMPDIR/failing-$1" real
  real="$(type -P "$1")"
  mkdir -p "$directory"
  cat > "$directory/$1" <<EOF
#!/bin/bash
if [[ "\$*" == $2 ]] && { [ "$3" = every ] || [ ! -e "$directory/failed" ]; }; then
  : > "$directory/failed"
  exit 1
fi
exec "$real" "\$@"
EOF
  chmod +x "$directory/$1"
  FAILING_PATH="$directory:$PATH"
}

# run_refused <hook>: run <hook> with the failing tool on its PATH alone, and
# require that it refuses the merge, by exit 2 or a printed deny.
run_refused() {
  local payload='{"tool_name":"Bash","tool_input":{"command":"gh pr merge 12 --squash"}}'
  # shellcheck disable=SC2016 # the inner bash expands its own positionals
  run --separate-stderr bash -c 'cd "$1" && printf %s "$2" | PATH="$4" bash "$3"' _ "$REPO" "$payload" "$1" "$FAILING_PATH"
  [ -e "${FAILING_PATH%%:*}/failed" ] || { echo "the tool never failed"; return 1; }
  [ "$status" -ne 2 ] || return 0
  [ "$status" -eq 0 ] && [ -n "$(deny_reason)" ] && return 0
  echo "exit $status, output: $output"
  return 1
}

# bats test_tags=protected
@test "neither gate allows a merge it owes a deny when it cannot read its input or jq cannot print the deny (case table)" {
  local tool pattern which cases=0
  link_signal_helper "$REPO"
  exempt_pull_request
  mgf_commit "$TEST_PATH" "$(test_source 'a label' 2)"
  while read -r tool pattern which; do
    cases=$((cases + 1))
    fail_tool "$tool" "$pattern" "$which"
    run_refused "$MGF_HOOK" || { echo "case $tool $which: merge gate"; return 1; }
    plant_exempt_bundle "$REPO" not-exempt
    rm "${FAILING_PATH%%:*}/failed"
    run_refused "$WORTHINESS_HOOK" || { echo "case $tool $which: worthiness gate"; return 1; }
    plant_exempt_bundle "$REPO" exempt
    rm "${FAILING_PATH%%:*}/failed"
  done <<'EOF'
jq *permissionDecisionReason* first
jq *permissionDecisionReason* every
cat '' every
EOF
  [ "$cases" -eq 3 ]
}

# bats test_tags=protected
@test "the worthiness gate refuses when it cannot list the tests in scope or read one's name or signal (case table)" {
  local tool pattern expected cases=0
  link_signal_helper "$REPO"
  mgf_commit "$TEST_PATH" "$(test_source 'a label' 2)"
  while IFS='|' read -r tool pattern expected; do
    cases=$((cases + 1))
    fail_tool "$tool" "$pattern" every
    run_refused "$WORTHINESS_HOOK" || { echo "case $tool $pattern"; return 1; }
    grep -qF -- "$expected" <<<"$stderr$output" || { echo "case $tool $pattern: $stderr$output"; return 1; }
    rm "${FAILING_PATH%%:*}/failed"
  done <<'EOF'
mktemp|*worthiness-records-*|cannot create a temporary file
jq|*.classification*|cannot read the determinism classifier's answer
jq|*.fullName*|cannot read the name or signal
jq|*.signal*|cannot read the name or signal
EOF
  [ "$cases" -eq 4 ]
}

# bats test_tags=protected
@test "the merge gate refuses when it dies before a decision, attended or unattended" {
  local payload='{"tool_name":"Bash","tool_input":{"command":"gh pr merge 12 --squash"}}' run_kind
  exempt_pull_request
  # Sourced by the hook's bash: once the gate has set its trap, the next file it
  # loads ends the shell the way bash ends when it cannot start a process.
  cat > "$BATS_TEST_TMPDIR/die-after-trap.sh" <<'EOF'
trap() { builtin trap "$@"; case "$1" in "$DIE_AFTER"*) .() { exit 128; } ;; esac; }
EOF
  for run_kind in attended unattended; do
    DIE_AFTER=_gate_refuse_broken_exit
    if [ "$run_kind" = unattended ]; then
      mkdir -p "$REPO/.gaia/local/protected"
      jq -n '{enabled: true, expires_at: (now + 3600 | floor | todate), may_merge: true}' > "$REPO/.gaia/local/protected/autonomy.json"
      DIE_AFTER=_gate_log_unattended_merge
    fi
    # shellcheck disable=SC2016 # the inner bash expands its own positionals
    run --separate-stderr env BASH_ENV="$BATS_TEST_TMPDIR/die-after-trap.sh" DIE_AFTER="$DIE_AFTER" \
      bash -c 'cd "$1" && printf %s "$2" | bash "$3"' _ "$REPO" "$payload" "$MGF_HOOK"
    [ "$status" -eq 2 ] || { echo "case $run_kind: exit $status, output: $output"; return 1; }
    grep -qF -- 'stopped (exit 128) before it reached a decision' <<<"$stderr" || { echo "case $run_kind: $stderr"; return 1; }
  done
}

# bats test_tags=protected
@test "the merge gate refuses when it cannot start a process after setting its trap" {
  local payload='{"tool_name":"Bash","tool_input":{"command":"gh pr merge 12 --squash"}}'
  [ "$(id -u)" -ne 0 ] || skip "root is not held to the process limit"
  exempt_pull_request
  # The limit drops once the gate has set its trap, so its next fork fails.
  # Bash retries a failed fork for about half a minute before it gives up.
  cat > "$BATS_TEST_TMPDIR/limit-after-trap.sh" <<'EOF'
trap() { builtin trap "$@"; case "$1" in _gate_refuse_broken_exit*) ulimit -u 1 ;; esac; }
EOF
  # shellcheck disable=SC2016 # the inner bash expands its own positionals
  run --separate-stderr env BASH_ENV="$BATS_TEST_TMPDIR/limit-after-trap.sh" \
    bash -c 'cd "$1" && printf %s "$2" | bash "$3"' _ "$REPO" "$payload" "$MGF_HOOK"
  [ "$status" -eq 2 ] || { echo "exit $status, output: $output, $stderr"; return 1; }
  grep -qF -- 'before it reached a decision' <<<"$stderr" || { echo "$stderr"; return 1; }
}

@test "an exempt pull request whose head already carries a success status is allowed with no POST" {
  exempt_pull_request
  mgf_status_success
  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  [ "$(mgf_post_count)" -eq 0 ]
}

# bats test_tags=protected
@test "from a linked worktree the main checkout's bundle decides, never the worktree's own" {
  local worktree="$BATS_TEST_TMPDIR/linked" main_checkout="$REPO" worktree_head
  exempt_pull_request not-exempt
  worktree_head="$(git -C "$REPO" rev-parse HEAD)"
  git -C "$REPO" checkout --quiet --detach
  git -C "$REPO" worktree add --quiet "$worktree" feature
  plant_exempt_bundle "$worktree" exempt

  REPO="$worktree" mgf_run_merge "gh pr merge 12 --squash"
  grep -qF -- 'has no audit record for its head' <<<"$(deny_reason)" || { echo "$output"; return 1; }
  [ ! -e "$worktree/.gaia/cli/calls.log" ] || return 1
  grep -qF -- "--root $(cd "$worktree" && pwd -P) " "$main_checkout/.gaia/cli/calls.log" || return 1

  # The same worktree merges once the main checkout's bundle proves it.
  plant_exempt_bundle "$main_checkout" exempt
  REPO="$worktree" mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  grep -qF -- "/statuses/${worktree_head} " <<<"$(mgf_post_lines)"
}

# Columns: state, exit status, what the check has to print.
REVIEW_GATE_CASES='exempt|0|
not-exempt|1|PR review: no review record for PR #12
silent|1|PR review: no review record for PR #12
parked-audit|1|ended parked'

# bats test_tags=protected
@test "the wiki chain's review gate asks for no review on an exempt pull request, and still refuses one with no proof or a parked audit (case table)" {
  local state expected_status expected cases=0
  while IFS='|' read -r state expected_status expected; do
    cases=$((cases + 1))
    row_fixture "$state" || { echo "case $state: fixture failed"; return 1; }
    if [ "$state" = parked-audit ]; then
      exempt_pull_request
      mgf_audit_record 12 parked >/dev/null
    else
      exempt_pull_request "$state"
    fi
    run bash "$MGF_REPO_ROOT/.gaia/scripts/pr-review-gate.sh" check --root "$REPO" --pr 12 --out-of-scope
    [ "$status" -eq "$expected_status" ] || { echo "case $state: exit $status, $output"; return 1; }
    if [ -n "$expected" ]; then
      grep -qF -- "$expected" <<<"$output" || { echo "case $state: $output"; return 1; }
    else
      [ -z "$output" ] || { echo "case $state: $output"; return 1; }
    fi
    grep -qF -- "--head $(git -C "$REPO" rev-parse HEAD)" "$REPO/.gaia/cli/calls.log" || { echo "case $state: the bundle was never asked"; return 1; }
  done <<<"$REVIEW_GATE_CASES"
  [ "$cases" -gt 0 ] && [ "$cases" -eq "$(grep -c . <<<"$REVIEW_GATE_CASES")" ]
}

# test_source <comment> <number>
test_source() {
  printf 'import {expect, test} from "vitest";\n// %s\ntest("renders a label", () => {\n  expect(1 + 1).toBe(%s);\n});' "$1" "$2"
}

# link_signal_helper <tree>: the worthiness gate runs the signal helper from the
# tree the merge acts on, and without it reads no test at all.
link_signal_helper() {
  mkdir -p "$1/.gaia/scripts"
  ln -s "$MGF_REPO_ROOT/.gaia/scripts/test-signals" "$1/.gaia/scripts/test-signals"
}

@test "a changed test with no verdict passes the worthiness gate when the main checkout's bundle proves the pull request exempt" {
  link_signal_helper "$REPO"
  mgf_commit "$TEST_PATH" "$(test_source 'a label' 2)"
  plant_exempt_bundle "$REPO" exempt
  mgf_run_merge "gh pr merge 12 --squash" "$WORTHINESS_HOOK"
  assert_allowed_silently
  [ "$(cat "$REPO/.gaia/cli/calls.log")" = "$(expected_call)" ]
}

# bats test_tags=protected
@test "a changed test with no verdict fails the worthiness gate on any answer but a proof for this very head, a worktree's own bundle included (case table)" {
  local answer worktree="$BATS_TEST_TMPDIR/linked"
  link_signal_helper "$REPO"
  mgf_commit "$TEST_PATH" "$(test_source 'a label' 2)"
  for answer in not-exempt exempt-with-exit-1 unknown-command another-head silent; do
    plant_exempt_bundle "$REPO" "$answer"
    mgf_run_merge "gh pr merge 12 --squash" "$WORTHINESS_HOOK"
    grep -qF -- 'renders a label' <<<"$(deny_reason)" || { echo "case $answer: $output"; return 1; }
    [ -s "$REPO/.gaia/cli/calls.log" ] || { echo "case $answer: the bundle was never asked"; return 1; }
    rm "$REPO/.gaia/cli/calls.log"
  done

  git -C "$REPO" worktree add --quiet -b linked "$worktree" feature
  link_signal_helper "$worktree"
  write_builtin_descriptor "$worktree"
  plant_exempt_bundle "$worktree" exempt
  REPO="$worktree" mgf_run_merge "gh pr merge 12 --squash" "$WORTHINESS_HOOK"
  grep -qF -- 'renders a label' <<<"$(deny_reason)" || { echo "case worktree-bundle: $output"; return 1; }
  [ ! -e "$worktree/.gaia/cli/calls.log" ]
}

# edit_test_on_branch <comment> <number>: a pull request that edits a test its
# base branch already holds, in a repository whose bundle is this checkout's.
edit_test_on_branch() {
  link_signal_helper "$REPO"
  mkdir -p "$REPO/.gaia/cli"
  printf '#!/usr/bin/env bash\nexec "%s" "$@"\n' "$MGF_REPO_ROOT/.gaia/cli/gaia" > "$REPO/.gaia/cli/gaia"
  chmod +x "$REPO/.gaia/cli/gaia"
  git -C "$REPO" checkout --quiet main
  mgf_commit "$TEST_PATH" "$(test_source 'a label' 2)"
  git -C "$REPO" push --quiet origin main
  git -C "$REPO" checkout --quiet -B feature main
  mgf_commit "$TEST_PATH" "$(test_source "$1" "$2")"
  MGF_PLANT_REVIEW='' mgf_record 12 false "docs: comment" "$TEST_PATH"
}

@test "a pull request that rewords a comment in a test passes both gates" {
  edit_test_on_branch 'the label' 2
  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently || return 1
  assert_one_post "$EXEMPT_DESCRIPTION" || return 1
  mgf_run_merge "gh pr merge 12 --squash" "$WORTHINESS_HOOK"
  assert_allowed_silently
}

@test "a pull request stacked on a branch that changes code, rewording only a comment in a test, passes both gates" {
  edit_test_on_branch 'the label' 2
  # The base branch holds the code change; the pull request adds the comment.
  git -C "$REPO" checkout --quiet -B parent main
  mgf_commit "apps/web/app/x.ts" "export const x = 1;"
  git -C "$REPO" push --quiet origin parent
  git -C "$REPO" checkout --quiet -B feature parent
  mgf_commit "$TEST_PATH" "$(test_source 'the label' 2)"
  CATCHUP_BASE_BRANCH=parent MGF_PLANT_REVIEW='' mgf_record 12 false "docs: comment" "$TEST_PATH"

  mgf_run_merge "gh pr merge 12 --squash" "$WORTHINESS_HOOK"
  assert_allowed_silently || return 1
  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
}

# bats test_tags=protected
@test "an exempt answer that comes after the deadline leaves the merge denied for its missing audit record" {
  exempt_pull_request
  printf '#!/usr/bin/env bash\nsleep 8\nprintf "exempt %%s\\n" "$8"\n' > "$REPO/.gaia/cli/gaia"
  GAIA_AUDIT_EXEMPT_DEADLINE_SECONDS=1 mgf_run_merge "gh pr merge 12 --squash"
  grep -qF -- 'has no audit record for its head' <<<"$(deny_reason)" || { echo "$output"; return 1; }
  [ "$(mgf_post_count)" -eq 0 ]
}

# bats test_tags=protected
@test "one changed value beside the reworded comment makes both gates deny" {
  edit_test_on_branch 'the label' 3
  mgf_run_merge "gh pr merge 12 --squash"
  grep -qF -- 'has no audit record for its head' <<<"$(deny_reason)" || { echo "$output"; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || return 1
  mgf_run_merge "gh pr merge 12 --squash" "$WORTHINESS_HOOK"
  grep -qF -- 'renders a label' <<<"$(deny_reason)" || { echo "$output"; return 1; }
}
