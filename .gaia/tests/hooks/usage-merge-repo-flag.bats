#!/usr/bin/env bats
#
# Bats suite for the foreign-repository half of .gaia/scripts/usage-merge.sh's
# operand scan: a `-R`/`--repo` flag, or a PR URL naming a repository other
# than the local origin's, leaves no resolvable operand, so the hook never
# reads the LOCAL repository's pull request of the same number. Split from
# usage-merge.bats to keep that suite under the file-size budget; the shared
# setup lives in helpers/usage-merge-env.sh.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/usage-merge-repo-flag.bats

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/usage-merge-env.sh"
  # shellcheck disable=SC2034  # read by build_repo in the helper
  SOURCE_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  unset CLAUDE_CODE_SESSION_ID GAIA_TALLY_PROJECTS_ROOT GAIA_USAGE_HOOKS_DISABLE
  unset GAIA_LEDGER_LOCK_FORCE_FALLBACK GAIA_LEDGER_LOCK_TIMEOUT_SECONDS GAIA_USAGE_MERGE_CAP_SECONDS GAIA_USAGE_RENDER_CAP_SECONDS
  export GAIA_LEDGER_LOCK_POLL_SECONDS=0.1
  export GIT_AUTHOR_NAME="GAIA Test" GIT_AUTHOR_EMAIL="gaia-test@example.com"
  export GIT_COMMITTER_NAME="GAIA Test" GIT_COMMITTER_EMAIL="gaia-test@example.com"
  GH_STUB_DIRECTORY="$TEMPORARY_DIRECTORY/ghstub"
  mkdir -p "$GH_STUB_DIRECTORY" "$TEMPORARY_DIRECTORY/bin"
  export GH_STUB_DIRECTORY
  make_stubs
  export PATH="$TEMPORARY_DIRECTORY/bin:$PATH"
  build_repo
  {
    segment_row branch:fix/foo s74 2026-09-23T09:00:00Z 400000 40000
  } >"$TELEMETRY_DIRECTORY/usage.jsonl"
  gh_view 45 45 fix/foo MERGED 2026-09-25T02:00:00Z
}

# No merge row and no pr edge for 45, no block naming it, and the local PR 45
# never read through gh.
assert_foreign_ignored() {
  [ "$status" -eq 0 ]
  lacks "Cost"
  lacks "--merge 45 "
  [ ! -f "$TELEMETRY_DIRECTORY/links.jsonl" ] || [ "$(merge_rows 45)" -eq 0 ] || return 1
  [ ! -f "$TELEMETRY_DIRECTORY/links.jsonl" ] || ! grep -q '"pr:45"' "$TELEMETRY_DIRECTORY/links.jsonl" || return 1
  [ ! -f "$GH_STUB_DIRECTORY/argv.log" ] || ! grep -q 'pr view 45' "$GH_STUB_DIRECTORY/argv.log" || return 1
}

@test "a PR URL for the origin repository still resolves, https and ssh remotes" {
  # The stub answers a URL operand from view.json.
  cp "$GH_STUB_DIRECTORY/view-45.json" "$GH_STUB_DIRECTORY/view.json"
  git -C "$REPO" remote add origin git@github.com:O/R.git
  run_merge "gh pr merge https://github.com/o/r/pull/45"
  [ "$status" -eq 0 ]
  has_line "Cost: 0.4M tokens, \$1.20, 0s"
  [ "$(merge_rows 45)" -eq 1 ]
  [ "$(merge_key 45)" = branch:fix/foo ]
  git -C "$REPO" remote set-url origin https://github.com/o/r.git
  run_merge "gh pr merge https://github.com/o/r/pull/45"
  has_line "Cost: 0.4M tokens, \$1.20, 0s"
  [ "$(merge_rows 45)" -eq 2 ]
  # The stub's view.json fallback answers an operand-less read too, so the
  # operand itself must have reached gh.
  [ "$(grep -c '^pr view https://github.com/o/r/pull/45 ' "$GH_STUB_DIRECTORY/argv.log")" -eq 2 ]
}

# ---------- A merge aimed at another repository is terminal ----------
#
# The current branch has its own pull request 12, which an operand-less
# `gh pr view` would answer. Every foreign spelling must leave that answer
# unread: no block, no merge row, no edge, no `pr view` call at all.

use_feature_branch() {
  git -C "$REPO" checkout -q -b feat/cur
  gh_view none 12 feat/cur "$1" "${2:-}"
}

# argv_has <pattern>: the gh stub's argv log holds a line matching the pattern.
argv_has() { [ -f "$GH_STUB_DIRECTORY/argv.log" ] && grep -q -- "$1" "$GH_STUB_DIRECTORY/argv.log"; }

# no_trace_of_12: neither a merge row nor a pr edge was written for PR 12.
no_trace_of_12() {
  [ -f "$TELEMETRY_DIRECTORY/links.jsonl" ] || return 0
  [ "$(merge_rows 12)" -eq 0 ] || return 1
  grep -q '"pr:12"' "$TELEMETRY_DIRECTORY/links.jsonl" && return 1
  return 0
}

assert_nothing_touched() {
  [ "$status" -eq 0 ] || return 1
  lacks "[PR cost]" || return 1
  lacks "Cost" || return 1
  lacks "--merge 12 " || return 1
  lacks "--merge 45 " || return 1
  if [ -f "$TELEMETRY_DIRECTORY/links.jsonl" ]; then
    [ "$(jq -s '[.[] | select(.kind == "merge")] | length' "$TELEMETRY_DIRECTORY/links.jsonl")" -eq 0 ] || return 1
    grep -q '"pr:' "$TELEMETRY_DIRECTORY/links.jsonl" && return 1
  fi
  argv_has '^pr view' && return 1
  return 0
}

foreign_spellings() {
  printf '%s\n' \
    "gh pr merge --repo x/y 45" \
    "gh pr merge 45 --repo x/y" \
    "gh pr merge -R x/y 45" \
    "gh pr merge 45 -R x/y" \
    "gh pr merge -Rx/y 45" \
    "gh pr merge --repo=x/y 45" \
    "gh pr merge --repo x/y" \
    "gh pr merge --squash --repo x/y" \
    "gh pr merge feat/cur --repo x/y" \
    "gh pr merge --repo o/other 45" \
    "gh pr merge -R other/r 45" \
    "gh pr merge -sR x/y 45" \
    "gh pr merge -R ghe.example.com/o/r 45" \
    "gh pr merge -R https://gitlab.com/o/r 45" \
    "gh pr merge -R o/r -R x/y 45" \
    "gh -R x/y pr merge 45" \
    "gh pr merge --subject 45 --repo x/y" \
    "gh pr merge https://github.com/x/y/pull/45" \
    "gh pr merge https://github.com/x/y/pull/45 --squash"
}

run_foreign_spellings() {
  local foreign_command
  git -C "$REPO" remote get-url origin >/dev/null 2>&1 || git -C "$REPO" remote add origin https://github.com/o/r.git
  while IFS= read -r foreign_command; do
    rm -f "$GH_STUB_DIRECTORY/argv.log"
    run_merge "$foreign_command"
    assert_nothing_touched || { printf 'failed for: %s\n%s\n' "$foreign_command" "$output" >&2; return 1; }
  done < <(foreign_spellings)
  # A multi-line body ahead of the flag cannot hide it.
  rm -f "$GH_STUB_DIRECTORY/argv.log"
  run_merge $'gh pr merge 45 --body "line one\nline two" --repo x/y'
  assert_nothing_touched
  # Nor can a merge quoted in an earlier command stand in for the real one.
  rm -f "$GH_STUB_DIRECTORY/argv.log"
  run_merge $'gh pr comment 45 --body "plan:\ngh pr merge 45\n" && gh pr merge 77 --repo x/y'
  assert_nothing_touched
}

@test "foreign merge spellings are terminal: no read, no block, no row (no origin URL, OPEN PR 12, MERGED PR 12)" {
  # No origin remote: a PR URL counts as foreign.
  run_merge "gh pr merge https://github.com/o/r/pull/45"
  assert_foreign_ignored

  # A feature branch whose own PR 12 is OPEN.
  use_feature_branch OPEN
  run_foreign_spellings

  # The same branch with PR 12 MERGED writes no row and no edge.
  gh_view none 12 feat/cur MERGED 2026-09-25T02:00:00Z
  run_foreign_spellings
}

# A repo flag naming origin is this repository, in every spelling gh accepts.
@test "a repo flag naming origin records the merge in every spelling" {
  local home_command expected_rows=0
  git -C "$REPO" remote add origin https://github.com/o/r.git
  while IFS= read -r home_command; do
    run_merge "$home_command"
    [ "$status" -eq 0 ] || { printf 'failed for: %s\n%s\n' "$home_command" "$output" >&2; return 1; }
    expected_rows=$((expected_rows + 1))
    [ "$(merge_rows 45)" -eq "$expected_rows" ] || { printf 'no merge row for: %s\n%s\n' "$home_command" "$output" >&2; return 1; }
  done <<'SPELLINGS'
gh pr merge -R o/r 45
gh pr merge 45 --repo o/r
gh pr merge --repo=o/r 45
gh pr merge -Ro/r 45
gh pr merge -R=o/r 45
gh pr merge -R O/R 45
gh pr merge -R "o/r" 45
gh pr merge -R github.com/o/r 45
gh pr merge -R https://github.com/o/r 45
gh pr merge -R https://github.com/o/r.git 45
gh pr merge -R git@github.com:o/r.git 45
gh -R o/r pr merge 45
gh --repo=O/r pr merge 45 --squash
SPELLINGS
}

@test "a later command's repo flag after a heredoc body does not stop the merge row" {
  git -C "$REPO" remote add origin https://github.com/o/r.git
  run_merge $'gh pr merge 45 --squash --body "$(cat <<\'EOF\'\nsay "hi; then\nEOF\n)" && grep -R TODO app'
  [ "$status" -eq 0 ]
  [ "$(merge_rows 45)" -eq 1 ]
}

@test "a repo flag naming origin is passed on to gh pr view" {
  git -C "$REPO" remote add origin https://github.com/o/r.git
  run_merge "gh pr merge -R o/r 45"
  argv_has '^pr view 45 --repo o/r --json'
}

@test "a repo flag closing a short-flag cluster takes the next word, so the number after it is the operand" {
  git -C "$REPO" remote add origin https://github.com/o/r.git
  run_merge "gh pr merge -sR o/r 45"
  [ "$status" -eq 0 ]
  argv_has '^pr view 45 --repo o/r --json'
  [ "$(merge_rows 45)" -eq 1 ]
}

# gh resolves a GitHub URL whatever host a proxy origin carries.
@test "a proxy origin matches on owner/repo, for a flag and for a PR URL" {
  cp "$GH_STUB_DIRECTORY/view-45.json" "$GH_STUB_DIRECTORY/view.json"
  git -C "$REPO" remote add origin http://local_proxy@127.0.0.1:8080/git/o/r
  run_merge "gh pr merge https://github.com/o/r/pull/45"
  [ "$(merge_rows 45)" -eq 1 ]
  run_merge "gh pr merge -R github.com/o/r 45"
  [ "$(merge_rows 45)" -eq 2 ]
}

# An ssh origin's host can be a config alias, so only its owner/repo is compared.
@test "a repo flag naming origin's owner/repo resolves under an ssh host alias" {
  git -C "$REPO" remote add origin git@github-work:o/r.git
  run_merge "gh pr merge -R https://github.com/o/r 45"
  [ "$(merge_rows 45)" -eq 1 ]
}

@test "control: no operand on a feature branch still resolves that branch's PR" {
  use_feature_branch OPEN
  run_merge "gh pr merge --squash"
  [ "$status" -eq 0 ]
  has_line "  ! merge not confirmed; boundary not recorded (record it: bash .gaia/scripts/usage.sh link --merge 12 --key branch:feat/cur)"
  argv_has '^pr view --json'
}

@test "control: no operand on a feature branch whose PR is MERGED records the merge" {
  use_feature_branch MERGED 2026-09-25T02:00:00Z
  run_merge "gh pr merge"
  [ "$status" -eq 0 ]
  grep -q '^Cost: ' <<<"$output"
  [ "$(merge_rows 12)" -eq 1 ]
  [ "$(merge_key 12)" = branch:feat/cur ]
}

@test "operand resolution never falls back to the current branch (branch name, gh cannot answer, unreadable operand, number-looking flag value)" {
  use_feature_branch MERGED 2026-09-25T02:00:00Z

  # A branch-name operand resolves that branch's PR, never the current branch's.
  gh_view mybranch 77 mybranch MERGED 2026-09-26T02:00:00Z
  run_merge "gh pr merge mybranch --squash"
  [ "$status" -eq 0 ]
  grep -q '^Cost: ' <<<"$output"
  [ "$(merge_rows 77)" -eq 1 ]
  [ "$(merge_key 77)" = branch:mybranch ]
  [ "$(merge_rows 12)" -eq 0 ]
  argv_has '^pr view mybranch '
  argv_has '^pr view --json' && return 1

  # A branch-name operand gh cannot answer never falls back either.
  rm -f "$GH_STUB_DIRECTORY/argv.log"
  run_merge "gh pr merge ghostbranch"
  [ "$status" -eq 0 ]
  lacks "--merge 12 "
  no_trace_of_12
  argv_has '^pr view ghostbranch '
  argv_has '^pr view --json' && return 1

  # An operand the scan cannot read never reads the current branch's PR.
  rm -f "$GH_STUB_DIRECTORY/argv.log"
  run_merge 'gh pr merge $(echo 45)'
  [ "$status" -eq 0 ]
  lacks "--merge 12 "
  no_trace_of_12
  argv_has '^pr view' && return 1
  # A multi-line body cuts the statement inside a quote, hiding the operand.
  rm -f "$GH_STUB_DIRECTORY/argv.log"
  run_merge $'gh pr merge --body "line one\nline two" 45'
  [ "$status" -eq 0 ]
  lacks "--merge 12 "
  no_trace_of_12
  argv_has '^pr view' && return 1

  # A flag value that looks like a number never becomes the operand.
  gh_view none 12 feat/cur OPEN ""
  local flag_spelling
  for flag_spelling in "--subject 99" "-t 99" "--body 99" "-b 99" "--match-head-commit 99" "-A 99" "--author-email 99"; do
    rm -f "$GH_STUB_DIRECTORY/argv.log"
    run_merge "gh pr merge $flag_spelling"
    [ "$status" -eq 0 ]
    has_line "  ! merge not confirmed; boundary not recorded (record it: bash .gaia/scripts/usage.sh link --merge 12 --key branch:feat/cur)" || { printf 'failed for: %s\n' "$flag_spelling" >&2; return 1; }
    argv_has '^pr view 99' && return 1
    argv_has '^pr view --json' || return 1
  done
  rm -f "$GH_STUB_DIRECTORY/argv.log"
  run_merge "gh pr merge -t 99 45"
  argv_has '^pr view 45 '
  argv_has '^pr view 99' && return 1
  true
}

# ---------- a hostile branch name never reaches a runnable hint ----------

# slow_render <secs>: usage.sh becomes a stand-in whose `pr` readout sleeps
# before printing; every other subcommand runs the real script.
slow_render() {
  mv "$REPO/.gaia/scripts/usage.sh" "$REPO/.gaia/scripts/usage-real.sh"
  printf '#!/usr/bin/env bash\nif [ "${1-}" = pr ]; then sleep %s; printf "[PR cost] late\\n"; exit 0; fi\nexec bash "${BASH_SOURCE[0]%%/*}/usage-real.sh" "$@"\n' \
    "$1" >"$REPO/.gaia/scripts/usage.sh"
}

@test "a hostile headRefName never prints raw or shell-active, only a hashed key (command substitution, metacharacters)" {
  gh_view 108 108 'x$(touch pwn)' OPEN ""
  run_merge "gh pr merge 108"
  [ "$status" -eq 0 ]
  [ ! -e "$REPO/pwn" ]
  lacks '$('
  lacks 'touch'
  grep -Eq 'link --merge 108 --key branch:%[0-9a-f]{16}\)$' <<<"$output"

  gh_view 108 108 'x;rm-rf' OPEN ""
  run_merge "gh pr merge 108"
  [ "$status" -eq 0 ]
  lacks 'rm-rf'
  grep -Eq 'link --merge 108 --(key branch:%[0-9a-f]{16}|branch <branch>)\)$' <<<"$output"
}

@test "the render-timeout rerun line for a hostile current branch names a hashed key" {
  git -C "$REPO" checkout -q -b 'x$(touch-pwn)'
  slow_render 8
  export GAIA_USAGE_RENDER_CAP_SECONDS=1
  run_merge "gh pr merge"
  [ "$status" -eq 0 ]
  [ ! -e "$REPO/pwn" ]
  lacks '$('
  grep -Eqx '! readout timed out after 1s; rerun: bash \.gaia/scripts/usage\.sh pr --key branch:%[0-9a-f]{16}' <<<"$output"
}

@test "a safe branch still prints a usable recovery command" {
  gh_view 109 109 fix/foo OPEN ""
  run_merge "gh pr merge 109"
  [ "$status" -eq 0 ]
  grep -qF 'link --merge 109 --key branch:fix/foo)' <<<"$output"
}

@test "a merge split over lines is read like its one-line form: its number, and a repo flag on the second line" {
  git -C "$REPO" remote add origin https://github.com/o/r.git
  use_feature_branch OPEN
  run_merge $'gh pr merge 45 \\\n--repo x/y'
  assert_nothing_touched
  run_merge $'true && gh pr \\\nmerge --squash \\\n45'
  [ "$status" -eq 0 ]
  [ "$(merge_rows 45)" -eq 1 ]
}
