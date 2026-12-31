#!/usr/bin/env bats
#
# The merge gate's GAIA-Audit bypass stamp (.claude/hooks/pr-merge-audit-check.sh
# with .claude/hooks/lib/audit-bypass-stamp.sh).
#
# A pull request the gate clears through a bypass (exempt, out of scope, or a
# manifest-only chore(deps)) has no audit record, so the gate itself posts the
# GAIA-Audit status branch protection waits on, immediately before the allow.
# The refusal state is the other half and the one that must hold: no POST on a
# deny, and none for a pull request cleared by its audit record rather than a
# bypass.
#
# Every case drives the real hook with a logging gh stub
# (helpers/merge-gate-fixture.sh) and asserts on the stub's log.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/bypass-audit-stamp.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  export MGF_PLANT_REVIEW=1
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/package-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/exempt-bundle.sh"
  mgf_init
  write_builtin_descriptor "$REPO"
  row_fixture_used=0
}

# row_fixture <label>: give a case-table row its own sandbox. The first row
# takes the one setup() built; each later row builds a fresh one under its own
# directory, because a row commits to the repository and rewrites the stub.
row_fixture() {
  unset GH_STUB_FAIL_BRANCHES GH_STUB_BASE_TIP
  if [ "$row_fixture_used" -eq 1 ]; then
    mkdir -p "$BATS_TEST_TMPDIR/row-$1"
    BATS_TEST_TMPDIR="$BATS_TEST_TMPDIR/row-$1" mgf_init || return 1
    write_builtin_descriptor "$REPO"
  fi
  row_fixture_used=1
}

# assert_one_post <description>: exactly one status POST, to the pull request's
# head, carrying the bypass fields and <description>, followed by the ready flip
# as the last gh call the gate made (the allow follows with nothing on stdout).
assert_one_post() {
  local head posts
  head="$(git -C "$REPO" rev-parse HEAD)"
  posts="$(mgf_post_lines)"
  [ "$(mgf_post_count)" -eq 1 ] || { printf 'expected one POST, log:\n%s\n' "$(cat "$MGF_GH_LOG")" >&2; return 1; }
  grep -qF -- "repos/test-owner/test-repo/statuses/${head}" <<<"$posts" || return 1
  grep -qF -- '-f state=success' <<<"$posts" || return 1
  grep -qF -- '-f context=GAIA-Audit' <<<"$posts" || return 1
  grep -qxF -- "api -X POST repos/test-owner/test-repo/statuses/${head} -f state=success -f context=GAIA-Audit -f description=$1" <<<"$posts" || return 1
  # The status comes first, then the draft-state read, and the draft flip is the
  # last gh call: a reviewer is notified only after the status that justifies it.
  [ "$(tail -n 3 "$MGF_GH_LOG")" = "${posts}
pr view 12 --json isDraft --jq .isDraft
pr ready 12" ] || { printf 'the POST is not followed by the ready flip as the last gh call:\n%s\n' "$(cat "$MGF_GH_LOG")" >&2; return 1; }
}

assert_allowed_silently() {
  [ "$status" -eq 0 ] || return 1
  [ -z "$output" ] || { printf 'expected an allow (empty stdout), got: %s\n' "$output" >&2; return 1; }
}

out_of_scope_pull_request() {
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
}

chore_deps_pull_request() {
  cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/chore-deps-skip.sh"
  mkdir -p "$REPO/.claude/hooks/lib"
  cp "$MGF_REPO_ROOT/.claude/hooks/lib/gaia-packages.sh" "$REPO/.claude/hooks/lib/gaia-packages.sh"
  cp "$MGF_REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$REPO/.claude/hooks/lib/safe-read.sh"
  mgf_commit "package.json" '{"name":"x","version":"1.0.1"}'
  mgf_record 12 false "chore(deps): bump x from 1.0.0 to 1.0.1" "package.json"
}

# --- out of scope and chore(deps): stamped before the allow ----------------------

@test "UAT-011: an out-of-scope or chore(deps) pull request is allowed and stamped before the allow" {
  local label
  for label in wiki-only manifest-only-chore-deps; do
    row_fixture "$label" || { echo "case $label: fixture failed"; return 1; }
    case "$label" in
      wiki-only)
        out_of_scope_pull_request
        ;;
      manifest-only-chore-deps)
        chore_deps_pull_request
        # Non-vacuity: package.json carries a label, so this is the
        # label-aware gate's allow, cleared by the waiver rather than an audit record.
        [ -n "$(cd "$REPO" && bash .gaia/scripts/resolve-audit-members.sh 2>/dev/null)" ] \
          || { echo "case $label: package.json carries no label"; return 1; }
        ;;
    esac
    mgf_run_merge "gh pr merge 12 --squash"
    assert_allowed_silently || { echo "case $label: not allowed silently"; return 1; }
    case "$label" in
      manifest-only-chore-deps) assert_one_post 'skipped: chore(deps) manifest-only' ;;
      *) assert_one_post 'skipped: out of scope' ;;
    esac || { echo "case $label: not exactly one stamp before the allow"; return 1; }
  done
}

@test "UAT-011: a wiki-only pull request whose head already carries a cleared GAIA-Audit status is allowed with no POST" {
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  mgf_status_success

  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  [ "$(mgf_post_count)" -eq 0 ]
  # Non-vacuity: the gate did read the statuses the fixture planted.
  grep -qF -- '/statuses --jq' "$MGF_GH_LOG"
}

# --- a bypass pull request makes no base lookup -----------------------------------
#
# The gate decides these bypasses before it asks GitHub for the base branch tip. Each state below would deny any pull
# request that did need the tip: the branches endpoint fails, or the tip it
# reports is a commit this checkout does not hold.

ABSENT_BASE_TIP=0123456789abcdef0123456789abcdef01234567

# assert_no_branches_call: the stub never saw the base branch lookup.
assert_no_branches_call() {
  if grep -qF -- '/branches/' "$MGF_GH_LOG"; then
    printf 'the gate looked up the base branch:\n%s\n' "$(cat "$MGF_GH_LOG")" >&2
    return 1
  fi
  return 0
}

@test "an out-of-scope or chore(deps) pull request is allowed with the branches lookup failing or the base tip absent locally, and the base never asked" {
  local row label kind lookup description
  for row in \
    "out-of-scope|branches-fail" \
    "out-of-scope|base-tip-absent" \
    "chore-deps|branches-fail" \
    "chore-deps|base-tip-absent"; do
    kind=${row%%|*}; lookup=${row#*|}; label="$kind/$lookup"
    row_fixture "${kind}-${lookup}" || { echo "case $label: fixture failed"; return 1; }
    case "$kind" in
      out-of-scope) out_of_scope_pull_request; description='skipped: out of scope' ;;
      chore-deps) chore_deps_pull_request; description='skipped: chore(deps) manifest-only' ;;
    esac
    case "$lookup" in
      branches-fail) export GH_STUB_FAIL_BRANCHES=1 ;;
      base-tip-absent) export GH_STUB_BASE_TIP="$ABSENT_BASE_TIP" ;;
    esac
    mgf_run_merge "gh pr merge 12 --squash"
    assert_allowed_silently || { echo "case $label: not allowed silently"; return 1; }
    assert_one_post "$description" || { echo "case $label: not exactly one stamp"; return 1; }
    assert_no_branches_call || { echo "case $label: the gate asked for the base"; return 1; }
  done
}

# --- exempt: only comments, docs or class names -----------------------------------
#
# The proof is `gaia audit exempt`, whose own suite covers what it accepts. The
# stub bundle stands in for its answer, so these cases cover what the gate asks,
# which bundle it asks, and what it does with each answer. The pull request is
# an app change with no review record: nothing but a proof can clear it.

EXEMPT_DESCRIPTION='skipped: comments, docs or class names only'

# exempt_pull_request [<answer>]: an unreviewed app change, with the main
# checkout's bundle giving <answer> (exempt when absent).
exempt_pull_request() {
  mgf_commit "apps/web/app/x.ts" "// a comment"
  MGF_PLANT_REVIEW='' mgf_record 12 false "docs: comment" "apps/web/app/x.ts"
  plant_exempt_bundle "$REPO" "${1:-exempt}"
}

deny_reason() {
  jq -r '.hookSpecificOutput | select(.permissionDecision == "deny") | .permissionDecisionReason' <<<"$output"
}

@test "an exempt pull request is allowed with no review and stamped once, the main checkout's bundle having been asked about the merge base and HEAD" {
  exempt_pull_request
  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  assert_one_post "$EXEMPT_DESCRIPTION"
  [ "$(cat "$REPO/.gaia/cli/calls.log")" = "audit exempt --root $(cd "$REPO" && pwd -P) --base $(git -C "$REPO" merge-base HEAD origin/main) --head $(git -C "$REPO" rev-parse HEAD)" ]
}

@test "an exempt pull request is cleared when the label resolver is missing" {
  exempt_pull_request
  rm "$REPO/.gaia/scripts/resolve-audit-members.sh"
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

# --- the refusal state ----------------------------------------------------------

@test "UAT-011: an in-scope pull request with no audit record is denied and nothing is posted" {
  mgf_commit "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "feat: x" "apps/web/app/x.ts"

  mgf_run_merge "gh pr merge 12 --squash"
  assert_denied_by_json
  [ "$(mgf_post_count)" -eq 0 ]
}

@test "UAT-011: an in-scope pull request cleared by its audit record is allowed with no bypass POST" {
  mgf_commit "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "feat: x" "apps/web/app/x.ts"
  mgf_audit_record 12 clean >/dev/null

  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  [ "$(mgf_post_count)" -eq 0 ]
}

@test "no stamp and a deny naming pull-or-push when the pull request's recorded head is not local HEAD" {
  local reason
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  mgf_commit "wiki/other.md" "unpushed"

  mgf_run_merge "gh pr merge 12 --squash"
  [ "$(mgf_post_count)" -eq 0 ] || return 1
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ] || return 1
  reason="$(jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output")"
  grep -qF -- 'not local HEAD' <<<"$reason" || return 1
  grep -qF -- 'git pull' <<<"$reason" || return 1
  grep -qF -- 'push this branch' <<<"$reason"
}

# Every bypass arm binds the recorded head before it calls the stamp, so the
# stamp's own head check is unreachable through the whole hook. These rows call
# the stamp the way the hook does: its real sibling and stamp library, the
# hook's own gate_emit_deny lifted from its text, $sha at local HEAD, and the
# logging gh stub answering the record.
#
# run_stamp <description>: gate_post_bypass_stamp <description> in $REPO.
run_stamp() {
  # shellcheck disable=SC2016 # the inner bash expands its own positionals
  run --separate-stderr bash -c '
    set -uo pipefail
    cd "$1" || exit 98
    gate_arm_note=""
    eval "$(awk "/^gate_emit_deny\\(\\) \\{/,/^}/" "$2")"
    command -v gate_emit_deny >/dev/null 2>&1 || { echo "the hook defines no gate_emit_deny" >&2; exit 97; }
    . "$3/audit-bypass-stamp.sh"
    . "$(dirname "$2")/pr-merge-audit-check-bypass.sh"
    sha=$(git rev-parse HEAD)
    gate_post_bypass_stamp "$4"
  ' _ "$REPO" "$MGF_HOOK" "$MGF_LIBRARY_DIRECTORY" "$1"
}

# Columns: bypass, how the recorded head differs from local HEAD.
STAMP_UNBOUND_HEAD_CASES='out-of-scope|local-ahead
out-of-scope|remote-ahead
out-of-scope|no-recorded-head
chore-deps|local-ahead
chore-deps|remote-ahead
chore-deps|no-recorded-head'

# bats test_tags=protected
@test "a bypass reaching the status stamp with a recorded head other than local HEAD is denied, with no POST and no ready flip (case table)" {
  local bypass head_state description label cases=0
  while IFS='|' read -r bypass head_state; do
    label="$bypass/$head_state"
    cases=$((cases + 1))
    row_fixture "${bypass}-${head_state}" || { echo "case $label: fixture failed"; return 1; }
    case "$bypass" in
      out-of-scope) out_of_scope_pull_request; description='skipped: out of scope' ;;
      chore-deps) chore_deps_pull_request; description='skipped: chore(deps) manifest-only' ;;
    esac
    case "$head_state" in
      local-ahead) mgf_commit "wiki/other.md" "unpushed" ;;
      remote-ahead)
        jq -c --arg head "$ABSENT_BASE_TIP" '.headRefOid = $head' "$MGF_STUB_DIRECTORY/record.json" > "$BATS_TEST_TMPDIR/moved.json"
        mv "$BATS_TEST_TMPDIR/moved.json" "$MGF_STUB_DIRECTORY/record.json"
        ;;
      no-recorded-head)
        jq -c '.headRefOid = null' "$MGF_STUB_DIRECTORY/record.json" > "$BATS_TEST_TMPDIR/moved.json"
        mv "$BATS_TEST_TMPDIR/moved.json" "$MGF_STUB_DIRECTORY/record.json"
        ;;
    esac
    # Non-vacuity: the record names pull request 12 and a head that is not local HEAD.
    [ "$(jq -r '.number' "$MGF_STUB_DIRECTORY/record.json")" = 12 ] || { echo "case $label: the record names no pull request"; return 1; }
    [ "$(jq -r '.headRefOid // ""' "$MGF_STUB_DIRECTORY/record.json")" = "$(git -C "$REPO" rev-parse HEAD)" ] \
      && { echo "case $label: the recorded head is local HEAD"; return 1; }

    run_stamp "$description"
    [ "$status" -eq 0 ] || { echo "case $label: status=$status stderr=$stderr"; return 1; }
    [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ] \
      || { echo "case $label: not denied, stdout: $output"; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "case $label: a status was posted"; return 1; }
    grep -qF -- 'pr ready' "$MGF_GH_LOG" && { echo "case $label: the pull request was flipped ready"; return 1; }
    grep -qF -- 'headRefOid' "$MGF_GH_LOG" || { echo "case $label: the stamp never read the record"; return 1; }
  done <<<"$STAMP_UNBOUND_HEAD_CASES"
  [ "$cases" -gt 0 ] && [ "$cases" -eq "$(grep -c . <<<"$STAMP_UNBOUND_HEAD_CASES")" ]
}

# The head GitHub reports on a numbered read after the classification is a
# commit nobody classified: the stamp must still land on local HEAD.
moved_head_after_record() {
  jq -c '.headRefOid = "0123456789abcdef0123456789abcdef01234567"' "$MGF_STUB_DIRECTORY/record.json" \
    > "$MGF_STUB_DIRECTORY/numbered-record.json"
}

@test "the stamp posts on the classified local HEAD even when a numbered head read would answer a moved head" {
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  moved_head_after_record

  mgf_run_merge "gh pr merge 12 --squash"
  assert_allowed_silently
  assert_one_post 'skipped: out of scope'
  ! grep -qF -- '0123456789abcdef0123456789abcdef01234567' "$MGF_GH_LOG"
}

# --- the draft flip and a rejected POST -------------------------------------------

@test "a failed ready flip, a non-draft, an unreadable draft state or a rejected POST still allows the bypass" {
  local label
  for label in ready-flip-fails not-a-draft unreadable-draft-state rejected-post; do
    row_fixture "$label" || { echo "case $label: fixture failed"; return 1; }
    out_of_scope_pull_request
    case "$label" in
      ready-flip-fails) : > "$MGF_STUB_DIRECTORY/ready-fails" ;;
      not-a-draft) printf 'false\n' > "$MGF_STUB_DIRECTORY/is-draft" ;;
      unreadable-draft-state) printf 'null\n' > "$MGF_STUB_DIRECTORY/is-draft" ;;
      rejected-post)
        sed -i.bak 's/\*" -X POST "\*) exit 0 ;;/*" -X POST "*) exit 1 ;;/' "$MGF_STUB_DIRECTORY/bin/gh"
        grep -qF -- '" -X POST "*) exit 1' "$MGF_STUB_DIRECTORY/bin/gh" \
          || { echo "case $label: the stub still accepts the POST"; return 1; }
        ;;
    esac
    mgf_run_merge "gh pr merge 12 --squash"
    assert_allowed_silently || { echo "case $label: not allowed silently"; return 1; }
    case "$label" in
      ready-flip-fails)
        [ "$(mgf_post_count)" -eq 1 ] || { echo "case $label: the status did not post once"; return 1; }
        grep -qF -- 'gh pr ready 12' <<<"$stderr" || { echo "case $label: stderr names no manual flip"; return 1; }
        ;;
      not-a-draft)
        [ "$(mgf_post_count)" -eq 1 ] || { echo "case $label: the status did not post once"; return 1; }
        grep -qF -- 'pr view 12 --json isDraft' "$MGF_GH_LOG" || { echo "case $label: the draft state was not read"; return 1; }
        grep -qF -- 'pr ready' "$MGF_GH_LOG" && { echo "case $label: a non-draft was flipped"; return 1; }
        grep -qF -- 'draft flip' <<<"$stderr" && { echo "case $label: stderr reports a draft flip"; return 1; }
        ;;
      unreadable-draft-state)
        grep -qF -- 'pr ready 12' "$MGF_GH_LOG" || { echo "case $label: no flip attempted"; return 1; }
        ;;
      rejected-post)
        grep -qF -- 'pr ready' "$MGF_GH_LOG" && { echo "case $label: flipped after a rejected POST"; return 1; }
        [ "$(mgf_post_count)" -eq 1 ] || { echo "case $label: the POST was not attempted once"; return 1; }
        grep -qF -- "description='skipped: out of scope'" <<<"$stderr" || { echo "case $label: stderr names no manual command"; return 1; }
        ;;
    esac
  done
}

# --- the audit record path: the gate allows and posts nothing ------------------
#
# A stale audit workflow and a legacy audit configuration on the base, the two
# shapes an adopter's tree can carry after the CI lane is gone. Neither may pull
# a same-repo pull request off the local path.

uat_004_fixture() {
  git -C "$REPO" checkout --quiet main
  mkdir -p "$REPO/.github/workflows"
  printf 'name: Code Review Audit\non: pull_request\n' > "$REPO/.github/workflows/code-review-audit.yml"
  mkdir -p "$REPO/.gaia"
  printf '# retired audit configuration\n' > "$REPO/.gaia/audit-ci.yml"
  [ -z "$1" ] || printf 'default_mode: %s\n' "$1" >> "$REPO/.gaia/audit-ci.yml"
  git -C "$REPO" add .github/workflows/code-review-audit.yml .gaia/audit-ci.yml
  git -C "$REPO" commit --quiet -m "stale audit lane"
  git -C "$REPO" push --quiet origin main
  git -C "$REPO" checkout --quiet -B feature main
  mgf_commit "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "feat: x" "apps/web/app/x.ts"
}

@test "UAT-004: a stale audit workflow, with or without default_mode: ci: the audit record allows the merge and the gate posts nothing" {
  local row label default_mode
  # A: stale workflow, no default_mode. B: stale workflow, default_mode: ci.
  for row in "A|" "B|ci"; do
    label=${row%%|*}; default_mode=${row#*|}
    row_fixture "fixture-$label" || { echo "case $label: fixture failed"; return 1; }
    uat_004_fixture "$default_mode"
    if [ -z "$default_mode" ]; then
      [ -f "$REPO/.gaia/audit-ci.yml" ] || { echo "case $label: legacy file missing"; return 1; }
      grep -q 'default_mode' "$REPO/.gaia/audit-ci.yml" && { echo "case $label: default_mode present"; return 1; }
    else
      grep -qx "default_mode: $default_mode" "$REPO/.gaia/audit-ci.yml" || { echo "case $label: default_mode missing"; return 1; }
    fi
    mgf_audit_record 12 clean >/dev/null

    mgf_run_merge "gh pr merge 12 --squash"
    assert_allowed_silently || { echo "case $label: not allowed silently"; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "case $label: the gate posted"; return 1; }
  done
}

@test "UAT-004: the merge gate carries no self-modification bypass" {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-text.sh"
  merge_gate_text "$MGF_HOOK" | grep -nE 'check_self_mod_only_update_pr|self_mod_only' && return 1
  true
}
