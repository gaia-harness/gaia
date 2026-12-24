#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check.sh: a bypass clears only the merge
# it was computed for. It must name the record's pull request and the head that
# is checked out here, and a parked or interrupted audit of that head overrides
# it. pr-merge-audit-check.bats says how every case drives the hook.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check-binding.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-cases.sh"
  merge_gate_cases_setup
}

# A checkout whose own pull request qualifies for a bypass that does not bind
# (the merge names another number, or the recorded head is not local HEAD)
# lets the record check decide for the named pull request's GitHub head: a
# clean record for that head clears the merge, and anything else denies,
# including a clean record for some other head or pull request. No bypass
# stamp is posted either way, since no bypass fired.
# Columns: bypass, how it is unbound, which record exists, expected outcome,
# and text a deny's reason must carry, where one is pinned.
UNBOUND_BYPASS_CASES='out-of-scope|other-pr|named-github-head|allow
out-of-scope|other-pr|none|deny|needs no audit
out-of-scope|other-pr|current-branch-local-head|deny
out-of-scope|stale-head|named-github-head|allow
out-of-scope|stale-head|none|deny|not local HEAD
out-of-scope|stale-head|current-branch-local-head|deny
chore-deps|other-pr|named-github-head|allow
chore-deps|other-pr|none|deny
chore-deps|other-pr|current-branch-local-head|deny
chore-deps|stale-head|named-github-head|allow
chore-deps|stale-head|none|deny
chore-deps|stale-head|current-branch-local-head|deny'

# bats test_tags=protected
@test "an unbound or stale-head bypass falls to the record check for the named pull request's GitHub head (case table)" {
  local bypass unbound record expected needle command_line named_github_head cases=0
  local other_github_head='0123456789abcdef0123456789abcdef01234567'
  while IFS='|' read -r bypass unbound record expected needle; do
    echo "case: $bypass $unbound $record -> $expected"
    cases=$((cases + 1))
    case "$bypass" in
      out-of-scope)
        rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
        mgf_init
        write_builtin_descriptor "$REPO"
        mgf_commit "wiki/page.md" "doc"
        mgf_record 12 false "docs: page" "wiki/page.md"
        ;;
      chore-deps)
        chore_deps_row "chore(deps): bump the github-actions group" package.json package.json pnpm-lock.yaml
        ;;
    esac
    # Control: bound, the bypass qualifies and allows with no record.
    if [ "$bypass" = chore-deps ]; then mgf_run_merge 'gh pr merge --squash'; else mgf_run_merge 'gh pr merge 12 --squash'; fi
    assert_allowed || { echo "control: the bypass did not qualify" >&2; return 1; }
    : > "$MGF_GH_LOG"
    case "$unbound" in
      other-pr)
        jq -c --arg head "$other_github_head" '.number = 31 | .headRefOid = $head' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json"
        named_github_head="$other_github_head"
        command_line='gh pr merge 31 --squash'
        [ "$record" != named-github-head ] || mgf_audit_record 31 clean "$named_github_head" >/dev/null
        ;;
      stale-head)
        named_github_head="$(git -C "$REPO" rev-parse HEAD)"
        [ "$record" != named-github-head ] || mgf_audit_record 12 clean "$named_github_head" >/dev/null
        mgf_commit "wiki/other.md" "unpushed"
        command_line='gh pr merge 12 --squash'
        ;;
    esac
    # A clean record for the checkout's own pull request at local HEAD, which
    # is not the named pull request's GitHub head.
    [ "$record" != current-branch-local-head ] || mgf_audit_record 12 clean >/dev/null
    [ "$(git -C "$REPO" rev-parse HEAD)" != "$named_github_head" ] || { echo "local HEAD is the named GitHub head; the case is not unbound" >&2; return 1; }
    mgf_run_merge "$command_line"
    if [ "$expected" = allow ]; then
      assert_allowed || return 1
    else
      assert_denied || return 1
      [ -z "$needle" ] || reason | grep -qF -- "$needle" || { printf 'reason lacks %s: %s\n' "$needle" "$(reason)" >&2; return 1; }
    fi
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for an unbound bypass" >&2; return 1; }
  done <<<"$UNBOUND_BYPASS_CASES"
  [ "$cases" -eq "$(grep -c . <<<"$UNBOUND_BYPASS_CASES")" ]
}

# bats test_tags=protected
@test "out-of-scope: the bypass denies a merge naming a pull request other than the record's" {
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_allowed || return 1
  mgf_run_merge 'gh pr merge 31 --squash'
  assert_denied || return 1
  [ "$(mgf_post_count)" -eq 1 ]
}

# Each bypass row is crossed with these --auto spellings that do not name
# local HEAD: no flag, the `=true` form, a flag naming another head, and local
# HEAD carried only as a --subject value, which binds nothing. Each must deny
# with no stamp POST; a bound --auto then allows, so the denies come from the
# binding and not from a bypass that never fired.
# bats test_tags=protected
@test "both bypasses deny an --auto merge that does not name local HEAD, posting no stamp (case table)" {
  local head row command_name command_line posts_before other='0123456789abcdef0123456789abcdef01234567' cases=0
  for row in out-of-scope chore-deps; do
    if [ "$row" = out-of-scope ]; then
      mgf_commit "wiki/page.md" "doc"
      mgf_record 12 false "docs: page" "wiki/page.md"
    else
      chore_deps_row "chore(deps): bump the github-actions group" package.json package.json pnpm-lock.yaml
    fi
    head="$(git -C "$REPO" rev-parse HEAD)"
    for command_name in auto-unbound auto-equals-unbound auto-other-head auto-head-as-subject; do
      echo "case: $row $command_name"
      cases=$((cases + 1))
      case "$command_name" in
        auto-unbound) command_line='gh pr merge 12 --auto --squash' ;;
        auto-equals-unbound) command_line='gh pr merge 12 --auto=true --squash' ;;
        auto-other-head) command_line="gh pr merge 12 --auto --squash --match-head-commit ${other}" ;;
        auto-head-as-subject) command_line="gh pr merge 12 --auto --squash --subject --match-head-commit=${head}" ;;
      esac
      posts_before="$(mgf_post_count)"
      mgf_run_merge "$command_line"
      assert_denied || return 1
      reason | grep -qF -- "--match-head-commit ${head}" || { printf 'deny does not name local HEAD as the binding head: %s\n' "$(reason)" >&2; return 1; }
      reason | grep -qF -- 'gh pr merge 12 ' || { printf 'deny does not suggest a command naming the pull request: %s\n' "$(reason)" >&2; return 1; }
      reason | grep -qF -- 'the head this bypass cleared' || { printf 'deny does not word the head as the bypass head: %s\n' "$(reason)" >&2; return 1; }
      reason | grep -qF -- 'audited head' && { printf 'a bypass deny calls the head audited: %s\n' "$(reason)" >&2; return 1; }
      [ "$(mgf_post_count)" -eq "$posts_before" ] || { echo "a bypass stamp was posted on the deny" >&2; return 1; }
    done
    echo "case: $row auto-bound"
    mgf_run_merge "gh pr merge 12 --auto --squash --match-head-commit ${head}"
    assert_allowed || return 1
  done
  [ "$cases" -eq 8 ]
}

@test "an unbound bypass names the spelling that binds, not an audit" {
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  mgf_run_merge 'gh pr merge feature --squash'
  assert_denied || return 1
  reason | grep -qF -- 'needs no audit (every path it changes is outside audit scope)' || return 1
  reason | grep -qF -- 'gaia audit run' && return 1
  true
}

# The unbound deny replaces only the record check's no-record and
# unreadable-target denies. A record deny with its own remedy, here the
# --auto binding of a pull request that holds a clean record, reaches the
# user as it is, or a retry of the same command meets the same deny.
@test "an unbound bypass passes the record check's --auto deny through, naming the head that binds" {
  local other_github_head='0123456789abcdef0123456789abcdef01234567'
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  jq -c --arg head "$other_github_head" '.number = 31 | .headRefOid = $head' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json"
  mgf_audit_record 31 clean "$other_github_head" >/dev/null
  mgf_run_merge 'gh pr merge 31 --auto --squash'
  assert_denied || return 1
  reason | grep -qF -- "--match-head-commit ${other_github_head}" || { printf 'deny does not name the binding head: %s\n' "$(reason)" >&2; return 1; }
  reason | grep -qF -- 'needs no audit' && { printf 'the unbound deny replaced the --auto deny: %s\n' "$(reason)" >&2; return 1; }
  mgf_run_merge "gh pr merge 31 --auto --squash --match-head-commit ${other_github_head}"
  assert_allowed
}

# A record check that dies before printing a decision (here SIGKILLed at its
# base-ancestry read) must not reach the
# harness as an allow: an empty answer from a dead check is not a clean record.
# The git wrapper kills only its own parent, the record check's subshell, and
# only on the ancestry read against a remote-tracking ref, so every other git
# call runs the real git.
# bats test_tags=protected
@test "an unbound bypass denies when the record check dies without printing a decision" {
  local other_github_head='0123456789abcdef0123456789abcdef01234567' real_git wrapper_directory kill_log
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  jq -c --arg head "$other_github_head" '.number = 31 | .headRefOid = $head' "$MGF_STUB_DIRECTORY/record.json" > "$MGF_STUB_DIRECTORY/numbered-record.json"
  mgf_audit_record 31 clean "$other_github_head" >/dev/null

  # Control: unharmed, the record check clears the merge.
  mgf_run_merge 'gh pr merge 31 --squash'
  assert_allowed || { echo "control: the clean record did not clear the merge" >&2; return 1; }

  real_git="$(command -v git)"
  wrapper_directory="$BATS_TEST_TMPDIR/git-killer"
  kill_log="$wrapper_directory/killed"
  mkdir -p "$wrapper_directory"
  cat > "$wrapper_directory/git" <<EOF
#!/usr/bin/env bash
case " \$* " in
  *" merge-base --is-ancestor "*" refs/remotes/origin/"*)
    printf '%s\n' "\$PPID" >> "$kill_log"
    kill -KILL "\$PPID"
    exit 1
    ;;
esac
exec "$real_git" "\$@"
EOF
  chmod +x "$wrapper_directory/git"
  : > "$MGF_GH_LOG"
  PATH="$wrapper_directory:$PATH" mgf_run_merge 'gh pr merge 31 --squash'

  [ -s "$kill_log" ] || { echo "the record check never reached its ancestry read; the fault was not injected" >&2; return 1; }
  assert_denied || return 1
  reason | grep -qF -- 'failed (exit 137) before it reached a decision' || { printf 'deny does not name the dead record check: %s\n' "$(reason)" >&2; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || { echo "a status was posted for a merge the record check never decided" >&2; return 1; }
}

# bats test_tags=protected
@test "both bypasses deny, naming pull-or-push, when the record's head is not local HEAD" {
  local moved_head='0123456789abcdef0123456789abcdef01234567'

  echo "case: out of scope"
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_allowed || return 1
  jq -c --arg head "$moved_head" '.headRefOid = $head' "$MGF_STUB_DIRECTORY/record.json" > "$BATS_TEST_TMPDIR/moved.json"
  mv "$BATS_TEST_TMPDIR/moved.json" "$MGF_STUB_DIRECTORY/record.json"
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_denied || return 1
  reason | grep -qF -- 'not local HEAD' || return 1
  reason | grep -qF -- 'git pull' || return 1

  echo "case: chore(deps)"
  chore_deps_row "chore(deps): bump the github-actions group" package.json package.json pnpm-lock.yaml
  mgf_run_merge
  assert_allowed || return 1
  jq -c --arg head "$moved_head" '.headRefOid = $head' "$MGF_STUB_DIRECTORY/record.json" > "$BATS_TEST_TMPDIR/moved.json"
  mv "$BATS_TEST_TMPDIR/moved.json" "$MGF_STUB_DIRECTORY/record.json"
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- 'not local HEAD' || return 1
  reason | grep -qF -- 'git pull'
}

# A bypass that would fire but for an unpushed commit, over a parked record for
# the pull request's GitHub head: the park is the deny, not pull-or-push.
@test "a stale-head bypass whose named head parked reports the park" {
  local github_head
  mgf_commit "wiki/page.md" "doc"
  mgf_record 12 false "docs: page" "wiki/page.md"
  github_head="$(git -C "$REPO" rev-parse HEAD)"
  mgf_audit_record 12 parked "$github_head" >/dev/null
  mgf_commit "wiki/other.md" "unpushed"
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_denied || return 1
  reason | grep -qF -- 'ended parked, not clean' || return 1
  reason | grep -qF -- 'git pull' && return 1
  [ "$(mgf_post_count)" -eq 0 ]
}

# A bypass never posts success over the driver's own failed verdict for the
# same head; each row proves the bypass fires first, then plants the record.
# bats test_tags=protected
@test "a bypass denies, posting no stamp, when an audit of its head parked or was interrupted (case table)" {
  local row verdict
  while IFS='|' read -r row verdict; do
    echo "case: $row $verdict"
    case "$row" in
      out-of-scope)
        rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
        mgf_init
        write_builtin_descriptor "$REPO"
        mgf_commit "wiki/page.md" "doc"
        mgf_record 12 false "docs: page" "wiki/page.md"
        ;;
      chore-deps)
        chore_deps_row "chore(deps): bump the github-actions group" package.json package.json pnpm-lock.yaml
        ;;
    esac
    mgf_run_merge
    assert_allowed || { echo "control: the bypass did not qualify" >&2; return 1; }
    : > "$MGF_GH_LOG"
    mgf_audit_record 12 "$verdict" >/dev/null
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "ended ${verdict}" || return 1
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a stamp was posted over the failed verdict" >&2; return 1; }
  done <<'CASES'
out-of-scope|parked
chore-deps|interrupted
CASES
}
