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
# an allow prints nothing. The bypass stamp's POSTs live in
# bypass-audit-stamp.bats and the fork refusal in cross-repo-refusal.bats.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-merge-audit-check.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-fixture.sh"
  . "$BATS_TEST_DIRNAME/helpers/package-fixture.sh"
  export MGF_PLANT_REVIEW=1
  mgf_init
  write_builtin_descriptor "$REPO"
  SETTINGS_ABSOLUTE_PATH="$MGF_REPO_ROOT/.claude/settings.json"
}

# reason: the deny's reason text, empty on an allow.
reason() {
  [ -n "$output" ] || return 0
  jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output"
}

assert_allowed() {
  [ "$status" -eq 0 ] || return 1
  [ -z "$output" ] || { printf 'expected an allow, got: %s\n' "$output" >&2; return 1; }
}

assert_denied() {
  [ "$status" -eq 0 ] || return 1
  [ "$(jq -r '.hookSpecificOutput.permissionDecision' <<<"$output")" = deny ] || { printf 'expected a deny, got: %s\n' "$output" >&2; return 1; }
}

# An in-scope pull request 12 whose head is REPO's HEAD.
in_scope_pr() {
  mgf_commit "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "feat: x" "apps/web/app/x.ts"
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
  local head previous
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
    wrong-head-field)
      mgf_audit_record 12 clean >/dev/null
      jq --arg head "$(git -C "$REPO" rev-parse HEAD^)" '.head = $head' "$REPO/.gaia/local/protected/audit/record-${head}.json" > "$BATS_TEST_TMPDIR/moved.json"
      mv "$BATS_TEST_TMPDIR/moved.json" "$REPO/.gaia/local/protected/audit/record-${head}.json"
      ;;
    no-driver | branch-driver)
      mgf_audit_record 12 clean >/dev/null
      if [ "$1" = no-driver ]; then
        jq 'del(.driver)' "$REPO/.gaia/local/protected/audit/record-${head}.json" > "$BATS_TEST_TMPDIR/driver.json"
      else
        jq '.driver = "/elsewhere/.claude/worktrees/x/.gaia/cli/gaia"' "$REPO/.gaia/local/protected/audit/record-${head}.json" > "$BATS_TEST_TMPDIR/driver.json"
      fi
      mv "$BATS_TEST_TMPDIR/driver.json" "$REPO/.gaia/local/protected/audit/record-${head}.json"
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

# gh carries no timeout, so each extra read widens the window in which a hung
# hook lets the merge through.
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

@test "out-of-scope diffs allow with no record (case table)" {
  local row
  for row in docs-metadata root-markdown docs-folder; do
    echo "case: $row"
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    case "$row" in
      docs-metadata) mgf_commit "wiki/concepts/PR Merge Workflow.md" "updated" ".gaia/templates/README.md" "updated" ;;
      root-markdown) mgf_commit "README.md" "# changed" ;;
      docs-folder) mgf_commit "docs/guide.md" "guide" ;;
    esac
    mgf_record 12 false "docs: x"
    mgf_run_merge
    assert_allowed || return 1
  done
}

# Claude's instruction files are harness: the protected set the classifier
# reads labels them `audited`, so a change to them alone never takes the
# out-of-scope bypass the docs-only rows above take.
# bats test_tags=protected
@test "instruction-only diffs need an audit record (case table)" {
  local row
  for row in rule skill claude-md; do
    echo "case: $row"
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    case "$row" in
      rule) mgf_commit ".claude/rules/fixture-rule.md" "# rule" ;;
      skill) mgf_commit ".claude/skills/fixture-skill/SKILL.md" "# skill" ;;
      claude-md) mgf_commit "CLAUDE.md" "# changed" ;;
    esac
    mgf_record 12 false "docs: x"
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for an instruction-only change" >&2; return 1; }
  done
}

# A branch that rewrites its own path classes so its app change reads as out of
# scope must not clear itself: the gate classifies by the merge base's copy.
# The branch's copy is proven to unlabel the app path, so the deny comes from
# the base's classes alone. The base carries neither owner the classifier reads
# `audited` globs from, so only the classes can label the change.
# bats test_tags=protected
@test "a branch that widens its own outOfScope classes still needs an audit record" {
  local widened
  git -C "$REPO" checkout -q main
  git -C "$REPO" rm -q .gaia/autonomy-protected-paths.json .gaia/scripts/audit-fix-verify-state-lib.sh
  git -C "$REPO" commit -q -m "no owners"
  git -C "$REPO" push -q origin main
  git -C "$REPO" checkout -q -B feature main
  widened="$(jq -c '.outOfScope += ["apps/**"] | .audited -= [".gaia/audit/path-classes.json"] | .maintainerAudited = ((.maintainerAudited // []) - [".gaia/audit/**", ".gaia/*.json"])' "$REPO/.gaia/audit/path-classes.json")"
  mgf_commit ".gaia/audit/path-classes.json" "$widened" "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "chore: x" ".gaia/audit/path-classes.json" "apps/web/app/x.ts"
  [ -z "$(bash "$REPO/.gaia/scripts/resolve-audit-members.sh" --root "$REPO")" ] || { echo "the widened branch copy still labels the change; the case proves nothing" >&2; return 1; }
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for a self-widened change" >&2; return 1; }
}

# A misspelled class key turns both bypasses off; the deny that follows names
# the key, not only the missing record.
@test "a misspelled path-class key is named in the merge deny" {
  local misspelled
  misspelled="$(jq -c '. + {specalist: ["wiki/**"]}' "$REPO/.gaia/audit/path-classes.json")"
  mgf_commit ".gaia/audit/path-classes.json" "$misspelled" "wiki/x.md" "x"
  mgf_record 12 false "docs: x" ".gaia/audit/path-classes.json" "wiki/x.md"
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
  reason | grep -qF -- "hold a key that is not a class (specalist)" || { printf 'the deny does not name the key: %s\n' "$(reason)" >&2; return 1; }
}

# A clean record does not carry a misspelled key onto the base branch: the copy
# read is the pull request's head, even from a checkout on another branch.
# bats test_tags=protected
@test "path classes that do not read at the pull request's head deny a clean-record merge, naming the key" {
  local classes="$REPO/.gaia/audit/path-classes.json" readable
  readable="$(cat "$classes")"
  mgf_commit ".gaia/audit/path-classes.json" "$(jq -c '. + {specalist: ["wiki/**"]}' "$classes")"
  mgf_record 12 false "chore: x" ".gaia/audit/path-classes.json"
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "hold a key that is not a class (specalist)" || { printf 'the deny does not name the key: %s\n' "$(reason)" >&2; return 1; }

  git -C "$REPO" checkout -q main
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "(specalist)" || { printf 'from main: %s\n' "$(reason)" >&2; return 1; }
  git -C "$REPO" checkout -q feature

  git -C "$REPO" rm -q .gaia/audit/path-classes.json
  git -C "$REPO" commit -q -m "remove"
  mgf_record 12 false "chore: x" ".gaia/audit/path-classes.json"
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "the branch removes" || { printf 'removed: %s\n' "$(reason)" >&2; return 1; }

  mkdir -p "${classes%/*}"
  mgf_commit ".gaia/audit/path-classes.json" "$readable" "apps/web/app/x.ts" "export const x = 1"
  mgf_record 12 false "chore: x" "apps/web/app/x.ts"
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_allowed
}

# The gate's own reader is the acting checkout's, which can be older than the
# one the pull request brings, as when a GAIA update is merged from main.
# bats test_tags=protected
@test "path classes are held to the reader their own pull request carries, not to the acting checkout's" {
  local classes="$REPO/.gaia/audit/path-classes.json" reader=.claude/hooks/lib/audit-scope.sh new_reader
  new_reader="$(sed 's/^_AUDIT_SCOPE_CLASS_KEYS=(/&brandNew /' "$MGF_REPO_ROOT/$reader")"
  [[ $new_reader == *'_AUDIT_SCOPE_CLASS_KEYS=(brandNew '* ]]
  mgf_commit "$reader" "$new_reader" .gaia/audit/path-classes.json "$(jq -c '. + {brandNew: ["wiki/**"]}' "$classes")"
  mgf_record 12 false "chore: x" "$reader" .gaia/audit/path-classes.json
  mgf_audit_record 12 clean >/dev/null
  git -C "$REPO" checkout -q main
  mgf_run_merge
  assert_allowed || return 1

  git -C "$REPO" checkout -q feature
  mgf_commit .gaia/audit/path-classes.json "$(jq -c '. + {brandOld: ["wiki/**"]}' "$classes")"
  mgf_record 12 false "chore: x" "$reader" .gaia/audit/path-classes.json
  mgf_audit_record 12 clean >/dev/null
  git -C "$REPO" checkout -q main
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "(brandOld)" || { printf 'the deny does not name only the unknown key: %s\n' "$(reason)" >&2; return 1; }

  git -C "$REPO" checkout -q feature
  mgf_commit "$reader" "${new_reader//.schema != 1/.schema != 2}" .gaia/audit/path-classes.json '{"schema": 2}'
  mgf_record 12 false "chore: x" "$reader" .gaia/audit/path-classes.json
  mgf_audit_record 12 clean >/dev/null
  git -C "$REPO" checkout -q main
  mgf_run_merge
  assert_allowed
}

# class_sample <glob>: one path the glob matches, derived from the glob itself
# so no class is retyped here: `**/` drops, `**` and `*` become a name.
class_sample() {
  printf '%s\n' "$1" | sed -e 's#\*\*/##g' -e 's#\*\*#agreement-sample.txt#g' -e 's#\*#agreement-sample#g'
}

# The resolver and the gate's out-of-scope bypass read the same classes, and
# must agree on every path: the bypass fires on a one-path diff exactly when
# the resolver prints no label for it. Every outOfScope glob in the committed
# path-classes.json contributes a sample that must be unlabeled and bypass, and
# every app glob one that must be labeled and deny, so the table cannot pass by
# both sides answering the same way everywhere.
@test "the label resolver and the out-of-scope bypass agree on every outOfScope and app glob of the path classes" {
  local classes="$MGF_REPO_ROOT/.gaia/audit/path-classes.json" row class glob sample labels rows=0 unlabeled=0 labeled=0
  [ -f "$classes" ]
  while IFS="$(printf '\t')" read -r class glob; do
    sample="$(class_sample "$glob")"
    echo "case: $class $glob -> $sample"
    rows=$((rows + 1))
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    mgf_commit "$sample" "agreement"
    mgf_record 12 false "chore: agreement" "$sample"
    labels="$(bash "$REPO/.gaia/scripts/resolve-audit-members.sh" --root "$REPO")" || { echo "resolver failed on $sample" >&2; return 1; }
    mgf_run_merge
    if [ -z "$labels" ]; then
      unlabeled=$((unlabeled + 1))
      [ "$class" = outOfScope ] || { echo "app sample $sample is unlabeled" >&2; return 1; }
      assert_allowed || { echo "resolver prints no label for $sample, but the bypass did not fire" >&2; return 1; }
    else
      labeled=$((labeled + 1))
      [ "$class" = app ] || { echo "outOfScope sample $sample is labeled $labels" >&2; return 1; }
      assert_denied || { echo "resolver labels $sample $labels, but the bypass fired" >&2; return 1; }
    fi
  done < <(jq -r '(.outOfScope[] | ["outOfScope", .]), (.app[] | ["app", .]) | @tsv' "$classes")
  [ "$rows" -eq "$(jq '(.outOfScope | length) + (.app | length)' "$classes")" ]
  [ "$unlabeled" -gt 0 ] && [ "$labeled" -gt 0 ]
}

# outOfScope takes all of .claude/ and .gaia/, so a hook, settings, path-class
# or protected-path change sits inside it; only the audited class that claims
# the file keeps the bypass shut. A `stripped` row runs on a base whose path
# classes carry no maintainer key, so no maintainer glob can claim the file.
# The path-classes row rewrites the file in compact form, so the branch's copy
# still classifies and the deny cannot come from a resolver that failed.
# bats test_tags=protected
@test "a member-owned change under an allowlisted folder needs an audit record (case table)" {
  local row path copy content classes cases=0
  for row in '.claude/settings.json full' '.claude/hooks/probe-hook.sh full' \
    '.gaia/audit/path-classes.json full' '.gaia/audit/path-classes.json stripped' \
    '.gaia/autonomy-protected-paths.json full' '.gaia/autonomy-protected-paths.json stripped'; do
    echo "case: $row"
    path="${row% *}"
    copy="${row#* }"
    cases=$((cases + 1))
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    classes="$REPO/.gaia/audit/path-classes.json"
    if [ "$copy" = stripped ]; then
      git -C "$REPO" checkout -q main
      jq 'with_entries(select(.key | startswith("maintainer") | not))' "$classes" > "$BATS_TEST_TMPDIR/stripped.json"
      cp "$BATS_TEST_TMPDIR/stripped.json" "$classes"
      git -C "$REPO" commit -q -m "strip maintainer keys" .gaia/audit/path-classes.json
      git -C "$REPO" push -q origin main
      git -C "$REPO" checkout -q -B feature main
      jq -e '[keys[] | select(startswith("maintainer"))] == []' "$classes" >/dev/null || { echo "fixture: maintainer keys survive" >&2; return 1; }
    fi
    content="{}"
    [ "$path" != .gaia/audit/path-classes.json ] || content="$(jq -c . "$classes")"
    mgf_commit "$path" "$content"
    mgf_record 12 false "chore: x" "$path"
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for an audited change" >&2; return 1; }
    mgf_audit_record 12 clean >/dev/null
    mgf_run_merge
    assert_allowed || return 1
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted on the audited allow" >&2; return 1; }
  done
  [ "$cases" -eq 6 ]
}

# The base's protected set is the only owner that labels this change: its path
# classes carry no maintainer key. Its blob is deleted, so the base lists the
# file but cannot read it. Reading that as "the base has no copy" would unlabel
# the change and fire the bypass.
# bats test_tags=protected
@test "a base owner copy git cannot read fires no bypass: the record check denies" {
  local classes="$REPO/.gaia/audit/path-classes.json" protected="$REPO/.gaia/autonomy-protected-paths.json" blob unlisted
  git -C "$REPO" checkout -q main
  jq 'with_entries(select(.key | startswith("maintainer") | not))' "$classes" > "$BATS_TEST_TMPDIR/stripped.json"
  cp "$BATS_TEST_TMPDIR/stripped.json" "$classes"
  git -C "$REPO" commit -q -m "strip maintainer keys" .gaia/audit/path-classes.json
  git -C "$REPO" push -q origin main
  git -C "$REPO" checkout -q -B feature main
  unlisted="$(jq -c '.root -= [".gaia/autonomy-*.json"]' "$protected")"
  mgf_commit ".gaia/autonomy-protected-paths.json" "$unlisted"
  mgf_record 12 false "chore: x" ".gaia/autonomy-protected-paths.json"
  [ -z "$(bash "$REPO/.gaia/scripts/resolve-audit-members.sh" --root "$REPO")" ] || { echo "the branch copy still labels the change; the case proves nothing" >&2; return 1; }
  blob="$(git -C "$REPO" rev-parse main:.gaia/autonomy-protected-paths.json)"
  rm "$REPO/.git/objects/${blob:0:2}/${blob:2}" || { echo "fixture: the base copy is not a loose object" >&2; return 1; }
  ! git -C "$REPO" cat-file -e "$blob" 2>/dev/null || { echo "fixture: the base copy is still readable" >&2; return 1; }
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "pull request 12 has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
  [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted for an unreadable base owner" >&2; return 1; }
}

# The diff is docs-only, so the out-of-scope bypass would allow it with a
# working resolver: here only the record check can decide.
# bats test_tags=protected
@test "a member resolver that cannot answer fires no bypass: the record check denies, and a clean record allows" {
  printf '#!/usr/bin/env bash\nexit 2\n' > "$REPO/.gaia/scripts/resolve-audit-members.sh"
  mgf_commit "docs/guide.md" "guide"
  mgf_record 12 false "docs: guide" "docs/guide.md"
  mgf_run_merge
  assert_denied || return 1
  reason | grep -qF -- "has no audit record for its head" || return 1
  mgf_audit_record 12 clean >/dev/null
  mgf_run_merge
  assert_allowed || return 1
  [ "$(mgf_post_count)" -eq 0 ]
}

# The resolver is replaced by one that answers an empty label set, exit 0, so
# only the gate's own classification of a changed path can keep the bypass shut.
# Each case first proves that resolver lets a docs-only diff bypass (allow, a
# stamp POST), so the later deny comes from the owned path alone.
# bats test_tags=protected
@test "an empty member set never fires the out-of-scope bypass on a roster-owned path (case table)" {
  local row posts_before label cases=0
  for row in .claude/hooks/probe-hook.sh .claude/settings.json; do
    echo "case: $row"
    cases=$((cases + 1))
    rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
    mgf_init
    write_builtin_descriptor "$REPO"
    printf '#!/usr/bin/env bash\nexit 0\n' > "$REPO/.gaia/scripts/resolve-audit-members.sh"
    chmod +x "$REPO/.gaia/scripts/resolve-audit-members.sh"

    mgf_commit "docs/guide.md" "guide"
    mgf_record 12 false "docs: guide" "docs/guide.md"
    mgf_run_merge
    assert_allowed || return 1
    posts_before="$(mgf_post_count)"
    [ "$posts_before" -ge 1 ] || { echo "control allow posted no bypass stamp" >&2; return 1; }

    mgf_commit "$row" "{}"
    label="$(bash -c '. "$1/.claude/hooks/lib/audit-scope.sh" && audit_scope_init "$1" && audit_label_for_path "$2"' _ "$REPO" "$row")"
    [ "$label" = audited ] || { echo "fixture: $row is not labeled audited" >&2; return 1; }
    mgf_record 12 false "docs: guide" "docs/guide.md" "$row"
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
    [ "$(mgf_post_count)" -eq "$posts_before" ] || { echo "a bypass stamp was posted for an audited change" >&2; return 1; }
  done
  [ "$cases" -eq 2 ]
}

# Each case first proves the out-of-scope bypass fires (allow, one stamp POST)
# with the resolver intact, so the later deny can only come from the resolver
# being gone or unrunnable, and the POST count staying put proves no bypass
# fired on the unknown label set.
# bats test_tags=protected
@test "a missing or non-executable member resolver fires no bypass on an out-of-scope diff (case table)" {
  local row resolver posts_before cases=0
  resolver="$REPO/.gaia/scripts/resolve-audit-members.sh"
  mgf_commit "docs/guide.md" "guide"
  mgf_record 12 false "docs: guide" "docs/guide.md"
  for row in missing not-executable; do
    echo "case: $row"
    cases=$((cases + 1))
    cp "$MGF_REPO_ROOT/.gaia/scripts/resolve-audit-members.sh" "$resolver"
    chmod +x "$resolver"
    mgf_run_merge
    assert_allowed || return 1
    posts_before="$(mgf_post_count)"
    [ "$posts_before" -ge 1 ] || { echo "control allow posted no bypass stamp" >&2; return 1; }
    case "$row" in
      missing) rm -f "$resolver" ;;
      not-executable) chmod -x "$resolver" ;;
    esac
    mgf_run_merge
    assert_denied || return 1
    reason | grep -qF -- "has no audit record for its head" || { printf 'reason is not the record deny: %s\n' "$(reason)" >&2; return 1; }
    [ "$(mgf_post_count)" -eq "$posts_before" ] || { echo "a bypass stamp was posted on the deny" >&2; return 1; }
  done
  [ "$cases" -eq 2 ]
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

# chore_deps_row <title> <commit path> <record paths...>: one chore(deps) case.
chore_deps_row() {
  local title="$1" commit_path="$2"
  shift 2
  rm -rf "$REPO" "$BATS_TEST_TMPDIR/gh-stub" "$CATCHUP_ORIGIN"
  export MGF_PLANT_REVIEW=1
  mgf_init
  write_builtin_descriptor "$REPO"
  cp "$MGF_REPO_ROOT/.gaia/scripts/chore-deps-skip.sh" "$REPO/.gaia/scripts/"
  cp "$MGF_LIBRARY_DIRECTORY/gaia-packages.sh" "$REPO/.claude/hooks/lib/"
  cp "$MGF_LIBRARY_DIRECTORY/safe-read.sh" "$REPO/.claude/hooks/lib/"
  mgf_commit "$commit_path" "{}"
  mgf_record 12 false "$title" "$@"
}

@test "chore(deps) bypass allows only a manifest-only record bound to the named pull request (case table)" {
  echo "case: manifest-only dep bump allows"
  chore_deps_row "chore(deps): bump the github-actions group" package.json package.json pnpm-lock.yaml
  mgf_run_merge
  assert_allowed || return 1

  echo "case: a merge naming another number denies"
  mgf_run_merge 'gh pr merge 31 --squash'
  assert_denied || return 1

  echo "case: a dep-bump title whose PR changes app/ needs a record"
  chore_deps_row "chore(deps): bump the github-actions group" apps/web/app/x.ts package.json apps/web/app/x.ts
  mgf_run_merge
  assert_denied || return 1

  echo "case: a record with no files needs a record"
  chore_deps_row "chore(deps): bump the github-actions group" apps/web/app/x.ts
  mgf_run_merge
  assert_denied || return 1

  echo "case: an ordinary title needs a record"
  chore_deps_row "feat: add a thing" package.json package.json
  mgf_run_merge
  assert_denied
}

@test "an empty range permits on a remote-verified base at the recorded head, and denies once HEAD leaves it" {
  # feature carries nothing main lacks: the range is empty.
  git -C "$REPO" reset --quiet --hard main
  mgf_record 12 false "chore: nothing"
  mgf_run_merge
  assert_allowed || return 1
  grep -qF -- 'the base-to-HEAD range is empty' <<<"$stderr" || return 1

  echo "case: a record head other than local HEAD keeps the range from deciding"
  jq -c '.headRefOid = "0123456789abcdef0123456789abcdef01234567"' "$MGF_STUB_DIRECTORY/record.json" > "$BATS_TEST_TMPDIR/moved.json"
  mv "$BATS_TEST_TMPDIR/moved.json" "$MGF_STUB_DIRECTORY/record.json"
  mgf_run_merge
  assert_denied
}

# On an empty range this gate scopes to local HEAD, so on a checkout synced to
# its base every merge would see an empty change set. Each row breaks one
# conjunct of gate_empty_is_decisive and must deny with no stamp: the merge
# names another pull request (the command binding), and the record's base
# branch is not fetched so the base falls to the default branch (the pr-record
# anchor). With no remote-tracking ref at all the base is local, which the
# anchor and the trust level both refuse; a pr-record anchor is only ever
# reached through a verified remote ref, so no row isolates the trust level.
@test "an empty range permits only when every conjunct holds (case table)" {
  local row command_line cases=0
  git -C "$REPO" reset --quiet --hard main
  mgf_record 12 false "chore: nothing"
  cp "$MGF_STUB_DIRECTORY/record.json" "$BATS_TEST_TMPDIR/original-record.json"
  echo "case: control"
  mgf_run_merge 'gh pr merge 12 --squash'
  assert_allowed || return 1
  for row in other-pr unfetched-base local-base; do
    echo "case: $row"
    cases=$((cases + 1))
    cp "$BATS_TEST_TMPDIR/original-record.json" "$MGF_STUB_DIRECTORY/record.json"
    command_line='gh pr merge 12 --squash'
    case "$row" in
      other-pr) command_line='gh pr merge 31 --squash' ;;
      unfetched-base)
        jq -c '.baseRefName = "release"' "$BATS_TEST_TMPDIR/original-record.json" > "$MGF_STUB_DIRECTORY/record.json"
        ;;
      local-base)
        git -C "$REPO" symbolic-ref --delete refs/remotes/origin/HEAD
        git -C "$REPO" update-ref -d refs/remotes/origin/main
        ;;
    esac
    : > "$MGF_GH_LOG"
    mgf_run_merge "$command_line"
    assert_denied || return 1
    grep -qF -- 'the base-to-HEAD range is empty' <<<"$stderr" && { printf 'the empty range decided row %s\n' "$row" >&2; return 1; }
    [ "$(mgf_post_count)" -eq 0 ] || { echo "a bypass stamp was posted on row $row" >&2; return 1; }
  done
  [ "$cases" -eq 3 ]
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
  cp "$MGF_REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$MGF_REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$1/.gaia/scripts/"
}

@test "a missing gate library denies the merge by name (case table)" {
  local library stage
  in_scope_pr
  mgf_audit_record 12 clean >/dev/null
  # Positive control: the full staged copy allows the cleared merge.
  stage_hooks_copy "$BATS_TEST_TMPDIR/staged-control"
  mgf_run_merge 'gh pr merge 12 --squash' "$BATS_TEST_TMPDIR/staged-control/.claude/hooks/pr-merge-audit-check.sh"
  assert_allowed || return 1
  for library in audit-scope.sh audit-scope-wiki.sh audit-base-provenance.sh repo-scope.sh repo-scope-segment.sh repo-scope-scan.sh repo-scope-home.sh safe-read.sh cross-repo-refusal.sh audit-bypass-stamp.sh verb-arming.sh main-root-lib.sh; do
    echo "case: $library"
    stage="$BATS_TEST_TMPDIR/staged-$library"
    stage_hooks_copy "$stage"
    if [ "$library" = main-root-lib.sh ]; then
      rm -f "$stage/.gaia/scripts/$library"
    else
      rm -f "$stage/.claude/hooks/lib/$library"
    fi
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
