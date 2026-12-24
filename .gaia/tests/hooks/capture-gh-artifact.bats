#!/usr/bin/env bats
#
# Bats suite for .claude/hooks/capture-gh-artifact.sh, the PostToolUse hook
# that drops a breadcrumb when `gh pr create` succeeds. Every test runs the
# hook with cwd = a tmp git repo, never the real repo root, and points
# GAIA_GH_ARTIFACT_CACHE_DIRECTORY at a per-test tmp dir so no test ever touches the
# real .gaia/local/cache/.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$BATS_TEST_DIRNAME/../helpers/utf8-locale.sh"
  HELPERS="$BATS_TEST_DIRNAME/helpers"
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  HOOK_ABSOLUTE_PATH="$REPO_ROOT/.claude/hooks/capture-gh-artifact.sh"
  LIBRARY_SOURCE="$REPO_ROOT/.gaia/scripts/gh-artifact-lib.sh"
  AUDIT_KEY_LIBRARY_SOURCE="$REPO_ROOT/.gaia/scripts/audit-key-lib.sh"

  export GIT_AUTHOR_NAME="GAIA Test"
  export GIT_AUTHOR_EMAIL="gaia-test@example.com"
  export GIT_COMMITTER_NAME="GAIA Test"
  export GIT_COMMITTER_EMAIL="gaia-test@example.com"

  CACHE="$BATS_TEST_TMPDIR/cache"
  mkdir -p "$CACHE"
  export GAIA_GH_ARTIFACT_CACHE_DIRECTORY="$CACHE"
  # This suite runs the REAL hook, so the PR-to-branch edge would be written
  # into the real tree's ledger from every case. The seam keeps the existing
  # breadcrumb cases exactly as they were; the edge cases unset it.
  export GAIA_USAGE_HOOKS_DISABLE=1
}

teardown() {
  [ -n "${REPO:-}" ] && rm -rf "$REPO"
  return 0
}

# Scaffolds a tmp git repo with the real lib copied in at its repo-relative
# path, so the hook's `source .gaia/scripts/gh-artifact-lib.sh` resolves.
# Also copies audit-key-lib.sh beside it: gaia_gh_artifact_path sources it via
# BASH_SOURCE (the same idiom gaia_gh_artifact_cache_directory uses for
# main-root-lib.sh), so without its sibling present the hook's own internal
# source would fail and no breadcrumb would ever be written, breaking every
# "writes the breadcrumb" test below for a reason unrelated to what they mean
# to exercise. Sets $REPO.
build_repo() {
  REPO="$("$HELPERS/tmp-git-repo.sh")"
  mkdir -p "$REPO/.gaia/scripts"
  cp "$LIBRARY_SOURCE" "$REPO/.gaia/scripts/gh-artifact-lib.sh"
  cp "$REPO_ROOT/.gaia/scripts/gh-repository-lib.sh" "$REPO/.gaia/scripts/"
  cp "$AUDIT_KEY_LIBRARY_SOURCE" "$REPO/.gaia/scripts/audit-key-lib.sh"
}

# run_hook <command> [stdout] [session_id]
run_hook() {
  local command="$1" tool_output="${2:-}" session_id="${3:-S1}" input
  input=$("$HELPERS/mock-hook-input.sh" post-tool-use "$session_id" Bash "$command" "$tool_output")
  invoke_hook "$input" "$HOOK_ABSOLUTE_PATH"
}

# run_hook_raw <json> - for payloads the helper's required-param mock cannot
# express (an empty session_id).
run_hook_raw() {
  local input="$1"
  invoke_hook "$input" "$HOOK_ABSOLUTE_PATH"
}

# breadcrumb_path <branch>: the exact keyed filename the hook (and the real
# gaia_gh_artifact_path) computes for <branch>. Sources the REAL, repo-level
# audit-key-lib.sh (not $REPO's copy) purely to compute the expected value
# with the same gaia_key_slug the production code calls, rather than keeping
# a second, potentially-drifting copy of the encoding rule in this test file.
breadcrumb_path() {
  local branch="$1"
  # shellcheck disable=SC1090
  source "$REPO_ROOT/.gaia/scripts/audit-key-lib.sh"
  printf '%s/gh-artifact-pr.%s.json' "$CACHE" "$(gaia_key_slug "$branch")"
}

# any_breadcrumb_exists: true iff ANY gh-artifact-pr*.json breadcrumb sits in
# $CACHE, regardless of its branch-slug. The "should not write" tests below
# assert no breadcrumb was written at all, not merely that one specific keyed
# name is absent, so this is a stronger and simpler check than reconstructing
# an exact expected filename for every negative case (several of which never
# check out a named branch at all).
any_breadcrumb_exists() {
  compgen -G "$CACHE/gh-artifact-pr*.json" >/dev/null 2>&1
}

# ---------- It writes the breadcrumb when it should ----------

@test "writes the breadcrumb on a successful gh pr create" {
  build_repo
  cd "$REPO"
  git checkout -b feat/x --quiet

  run_hook "gh pr create --title x --body y" "https://github.com/gaia-react/gaia/pull/712"
  [ "$status" -eq 0 ]
  [ -z "$output" ]

  breadcrumb_file="$(breadcrumb_path "feat/x")"
  [ -f "$breadcrumb_file" ]
  jq -e '.number | type == "number"' "$breadcrumb_file" >/dev/null
  [ "$(jq -r '.type' "$breadcrumb_file")" = "pr" ]
  [ "$(jq -r '.number' "$breadcrumb_file")" = "712" ]
  [ "$(jq -r '.repo' "$breadcrumb_file")" = "gaia-react/gaia" ]
  [ "$(jq -r '.branch' "$breadcrumb_file")" = "feat/x" ]
  [ "$(jq -r '.session_id' "$breadcrumb_file")" = "S1" ]
  jq -e '.ts | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$")' "$breadcrumb_file" >/dev/null
  [ "$(jq -r 'keys | @csv' "$breadcrumb_file")" = '"branch","number","repo","session_id","ts","type"' ]
}

@test "a separator form (cd /tmp && gh pr create) also matches and writes" {
  build_repo
  cd "$REPO"
  git checkout -b feat/y --quiet

  run_hook "cd /tmp && gh pr create --title x" "https://github.com/gaia-react/gaia/pull/900"
  [ "$status" -eq 0 ]

  breadcrumb_file="$(breadcrumb_path "feat/y")"
  [ -f "$breadcrumb_file" ]
  [ "$(jq -r '.number' "$breadcrumb_file")" = "900" ]
}

# Case-table checks: each names its row and returns 1 explicitly, so a failing
# row reports its label and fails the test.
check_status_zero() {
  [ "$status" -eq 0 ] || { echo "case $1: status=$status output=$output"; return 1; }
}
check_silent() {
  check_status_zero "$1" || return 1
  [ -z "$output" ] || { echo "case $1: unexpected output: $output"; return 1; }
}
check_no_breadcrumb() {
  any_breadcrumb_exists && { echo "case $1: a breadcrumb was written"; return 1; }
  return 0
}
check_breadcrumb_for() {
  [ -f "$(breadcrumb_path "$2")" ] || { echo "case $1: no breadcrumb for $2"; return 1; }
}
reset_cache() {
  rm -f "$CACHE"/gh-artifact-pr*.json
}

# ---------- It does NOT write when it should not ----------

# The issue row keeps the forensics write-allowlist intact; the prose row has
# no shell separator; the detached-HEAD row is refused by the lib for an empty
# branch, so it runs last on the shared repo.
@test "no breadcrumb is written for gh issue create, a non-Bash call, prose, empty stdout, no URL, an empty session_id or a detached HEAD" {
  local input
  build_repo
  cd "$REPO"

  git checkout -b feat/issue --quiet
  run_hook "gh issue create --repo gaia-react/gaia --label gaia-forensics --title t --body-file f" \
    "https://github.com/gaia-react/gaia/issues/415"
  check_status_zero issue-create
  check_no_breadcrumb issue-create

  reset_cache
  input=$("$HELPERS/mock-hook-input.sh" post-tool-use S1 Edit "gh pr create")
  invoke_hook "$input" "$HOOK_ABSOLUTE_PATH"
  check_status_zero non-bash
  check_no_breadcrumb non-bash

  reset_cache
  run_hook 'git commit -m "run gh pr create next"' ""
  check_status_zero prose-mention
  check_no_breadcrumb prose-mention

  reset_cache
  run_hook "gh pr create --title x --body y" ""
  check_status_zero empty-stdout
  check_no_breadcrumb empty-stdout

  reset_cache
  run_hook "gh pr create --title x --body y" "Creating pull request..."
  check_status_zero no-url
  check_no_breadcrumb no-url

  reset_cache
  git checkout -b feat/nosid --quiet
  input=$(jq -n --arg t "Bash" --arg c "gh pr create --title x --body y" \
    --arg o "https://github.com/gaia-react/gaia/pull/712" \
    '{session_id: "", transcript_path: "/tmp/transcript.jsonl", cwd: ".",
      hook_event_name: "PostToolUse", tool_name: $t, tool_input: {command: $c},
      tool_response: {stdout: $o, stderr: "", interrupted: false}}')
  run_hook_raw "$input"
  check_status_zero empty-session-id
  check_no_breadcrumb empty-session-id

  reset_cache
  git checkout --detach --quiet
  run_hook "gh pr create --title x --body y" "https://github.com/gaia-react/gaia/pull/712"
  check_status_zero detached-head
  check_no_breadcrumb detached-head
}

# ---------- Shared arming decision (data proof, bound, tokenizer) ----------

# A heredoc body is proven data and writes nothing, while the same text outside
# it writes; padded past the arming bound the proof is not attempted and it
# writes; a quoted verb in the first command arms through the tokenizer; a
# multi-statement command still writes.
@test "a create inside a heredoc body writes nothing; outside it, past the arming bound, with a quoted verb or after another statement it writes" {
  local heredoc_command pad
  build_repo
  cd "$REPO"

  git checkout -b feat/heredoc --quiet
  heredoc_command=$'cat > /tmp/notes.txt <<EOF\ngh pr create --title x\nEOF'
  run_hook "$heredoc_command" "https://github.com/gaia-react/gaia/pull/712"
  check_status_zero heredoc-body
  check_no_breadcrumb heredoc-body
  run_hook "gh pr create --title x" "https://github.com/gaia-react/gaia/pull/712"
  check_status_zero heredoc-text-unwrapped
  check_breadcrumb_for heredoc-text-unwrapped feat/heredoc

  git checkout -b feat/overbound --quiet
  pad=$(printf 'x%.0s' $(seq 1 16400))
  heredoc_command=$'cat > /tmp/notes.txt <<EOF\n'"$pad"$'\ngh pr create --title x\nEOF'
  [ "${#heredoc_command}" -gt 16384 ] || { echo "case over-bound: payload not past the bound"; return 1; }
  run_hook "$heredoc_command" "https://github.com/gaia-react/gaia/pull/712"
  check_status_zero over-bound
  check_breadcrumb_for over-bound feat/overbound

  git checkout -b feat/quoted --quiet
  run_hook 'gh pr "create" --title x' "https://github.com/gaia-react/gaia/pull/712"
  check_status_zero quoted-verb
  check_breadcrumb_for quoted-verb feat/quoted

  git checkout -b feat/multi --quiet
  run_hook "echo start && gh pr create --title x" "https://github.com/gaia-react/gaia/pull/712"
  check_status_zero multi-statement
  check_breadcrumb_for multi-statement feat/multi
}

# ---------- A missing dependency degrades silently ----------

# The lib and hook-payload rows each need their own tree: the lib row stages a copy of the hook (it
# resolves gh-artifact-lib.sh off its OWN location, so running
# $HOOK_ABSOLUTE_PATH from a lib-less directory would reach the real checkout's
# lib and record normally; `stage_hook_repo` keeps the verb-arming load
# resolvable so the hook reaches the gh-artifact load), and the hook-payload row
# stages the whole lib directory less that one file.
@test "a missing jq, gh-artifact lib or hook-payload library degrades to exit 0, no output and no breadcrumb, and a missing jq writes no edge" {
  local nojq_bin input

  build_repo
  cd "$REPO"
  git checkout -b feat/nojq --quiet
  nojq_bin="$(path_allowlist bash cat git)"
  input=$("$HELPERS/mock-hook-input.sh" post-tool-use S1 Bash "gh pr create --title x" \
    "https://github.com/gaia-react/gaia/pull/712")
  PATH="$nojq_bin" invoke_hook "$input" "$HOOK_ABSOLUTE_PATH"
  check_silent jq-absent
  check_no_breadcrumb jq-absent

  git checkout -b feat/nojq-edge --quiet
  unset GAIA_USAGE_HOOKS_DISABLE
  input=$("$HELPERS/mock-hook-input.sh" post-tool-use S1 Bash "gh pr create --title x" \
    "https://github.com/gaia-react/gaia/pull/80")
  PATH="$nojq_bin" invoke_hook "$input" "$HOOK_ABSOLUTE_PATH"
  check_silent jq-absent-edge
  [ ! -e "$(edge_file)" ] || { echo "case jq-absent-edge: an edge was written"; return 1; }
  export GAIA_USAGE_HOOKS_DISABLE=1

  cd "$BATS_TEST_TMPDIR"
  rm -rf "$REPO"
  reset_cache
  stage_hook_repo
  rm -f "$REPO/.gaia/scripts/gh-artifact-lib.sh"
  cd "$REPO"
  git checkout -b feat/nolib --quiet
  run_staged_hook "gh pr create --title x" "https://github.com/gaia-react/gaia/pull/712"
  check_silent lib-absent
  check_no_breadcrumb lib-absent

  cd "$BATS_TEST_TMPDIR"
  rm -rf "$REPO"
  reset_cache
  build_repo
  mkdir -p "$REPO/.claude/hooks"
  cp -R "$REPO_ROOT/.claude/hooks/lib" "$REPO/.claude/hooks/lib"
  rm -f "$REPO/.claude/hooks/lib/hook-payload.sh"
  cp "$HOOK_ABSOLUTE_PATH" "$REPO/.claude/hooks/capture-gh-artifact.sh"
  cd "$REPO"
  input=$("$HELPERS/mock-hook-input.sh" post-tool-use S1 Bash "gh pr create --fill" "https://github.com/acme/widgets/pull/7")
  invoke_hook "$input" "$REPO/.claude/hooks/capture-gh-artifact.sh"
  check_silent hook-payload-absent
  check_no_breadcrumb hook-payload-absent
}

# ---------- Injection safety ----------

@test "a hostile repo slug (command substitution, shell metacharacter) never executes and writes no breadcrumb" {
  build_repo
  cd "$REPO"

  git checkout -b feat/inject --quiet
  run_hook "gh pr create --title x" 'https://github.com/o$(touch CANARY)/n/pull/1'
  check_status_zero command-substitution
  [ -e "$REPO/CANARY" ] && { echo "case command-substitution: CANARY created in repo"; return 1; }
  check_no_breadcrumb command-substitution
  [ -e "$CACHE/CANARY" ] && { echo "case command-substitution: CANARY created in cache"; return 1; }

  reset_cache
  git checkout -b feat/inject2 --quiet
  run_hook "gh pr create --title x" "https://github.com/o;id/n/pull/1"
  check_status_zero metacharacter
  check_no_breadcrumb metacharacter
}

# ---------- Registration ----------

# `Bash(gh pr create *)` never spawns a hook for `gh -R <repo> pr create`.
@test "registered behind Bash(gh *) in both settings files' PostToolUse Bash matcher" {
  local settings_file
  for settings_file in "$REPO_ROOT/.claude/settings.json" "$REPO_ROOT/apps/web/.claude/settings.json"; do
    hook_registered "$settings_file" \
      '.hooks.PostToolUse[] | select(.matcher == "Bash")' capture-gh-artifact.sh
    jq -e '[.hooks.PostToolUse[].hooks[] | select(.command | contains("/capture-gh-artifact.sh")) | .if] == ["Bash(gh *)"]' \
      "$settings_file" >/dev/null
  done
}

@test "the hook file is executable" {
  [ -x "$HOOK_ABSOLUTE_PATH" ]
}

# The verb-arming load resolves off the hook's own BASH_SOURCE, so corrupting
# it needs a COPY of the hook staged inside the tmp repo. $HOOK_ABSOLUTE_PATH would
# always reach the real checkout's lib, where the case cannot be expressed.
stage_hook_repo() {
  build_repo
  mkdir -p "$REPO/.claude/hooks/lib"
  cp "$REPO_ROOT/.claude/hooks/lib/hook-payload.sh" "$REPO/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming.sh" "$REPO/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-walk.sh" "$REPO/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-view.sh" "$REPO/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-live-helpers.sh" "$REPO/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-live-view.sh" "$REPO/.claude/hooks/lib/"
  cp "$REPO_ROOT"/.claude/hooks/lib/repo-scope*.sh "$REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$REPO/.claude/hooks/lib/"
  STAGED_HOOK="$REPO/.claude/hooks/capture-gh-artifact.sh"
  cp "$HOOK_ABSOLUTE_PATH" "$STAGED_HOOK"
  chmod +x "$STAGED_HOOK"
}

# run_staged_hook <command> <stdout> [interpreter]
run_staged_hook() {
  local input interpreter="${3:-bash}"
  input=$("$HELPERS/mock-hook-input.sh" post-tool-use S1 Bash "$1" "$2")
  run bash -c 'printf %s "$1" | "$3" "$2"' _ "$input" "$STAGED_HOOK" "$interpreter"
}

# ---------- The PR-to-branch edge in the usage ledger ----------

edge_file() { printf '%s/.gaia/local/telemetry/links.jsonl' "$REPO"; }

# check_no_pr_edge LABEL: the ledger is absent or holds no pr: edge.
check_no_pr_edge() {
  [ -f "$(edge_file)" ] || return 0
  grep -q '"pr:' "$(edge_file)" && { echo "case $1: a pr: edge was recorded"; return 1; }
  return 0
}

# A repo flag in any spelling, even after a multi-line body, names a repository
# the edge cannot vouch for, so no edge is recorded. The ledger is cleared
# between rows so the recording row asserts its own single edge.
@test "the pr:<N> edge is recorded, normalizing a worktree branch spelling, unless a repo flag in any spelling or after a multi-line body names the repository" {
  build_repo
  cd "$REPO"
  unset GAIA_USAGE_HOOKS_DISABLE

  git checkout -b feat/foreign --quiet
  run_hook "gh pr create --repo x/y --title t" "https://github.com/x/y/pull/79"
  check_status_zero repo-long
  run_hook "gh pr create -R x/y --title t" "https://github.com/x/y/pull/80"
  run_hook "gh pr create --title t --repo=x/y" "https://github.com/x/y/pull/81"
  check_no_pr_edge repo-flag-spellings

  rm -f "$(edge_file)"
  git checkout -b feat/foreign-body --quiet
  run_hook $'gh pr create --title t --body "line one\nline two" --repo x/y' "https://github.com/x/y/pull/82"
  check_status_zero multi-line-body
  run_hook $'gh pr create --body "line one\nline two" -Rx/y' "https://github.com/x/y/pull/83"
  check_no_pr_edge multi-line-body

  rm -f "$(edge_file)"
  reset_cache
  git checkout -b worktree-debt+42-fix --quiet
  run_hook "gh pr create --title x --body y" "https://github.com/gaia-react/gaia/pull/77"
  check_silent records-edge
  [ "$(jq -sc '[.[] | [.kind, .child, .parent, .source]]' "$(edge_file)")" = '[["edge","pr:77","branch:debt/42-fix","gh-pr-create"]]' ] \
    || { echo "case records-edge: ledger is $(cat "$(edge_file)")"; return 1; }
  check_breadcrumb_for records-edge worktree-debt+42-fix
}

# A repo flag naming origin is this repository, so the edge is still recorded;
# one naming another repository records nothing, ahead of the subcommand too.
@test "a repo flag naming origin records the pr:<N> edge in every spelling, and one naming another repository does not" {
  local create_command number=200
  start_edge_case feat/home-flag

  while IFS= read -r create_command; do
    rm -f "$(edge_file)"
    number=$((number + 1))
    run_hook "$create_command" "https://github.com/gaia-react/gaia/pull/$number"
    [ "$status" -eq 0 ]
    [ "$(jq -sc '[.[] | .child]' "$(edge_file)" 2>/dev/null)" = "[\"pr:$number\"]" ] \
      || { echo "case no-edge: $create_command"; return 1; }
  done <<'SPELLINGS'
gh pr create -R gaia-react/gaia --title t
gh pr create --title t --repo gaia-react/gaia
gh pr create --repo=GAIA-React/Gaia --title t
gh pr create -Rgaia-react/gaia --title t
gh pr create -R "gaia-react/gaia" --title t
gh pr create -R github.com/gaia-react/gaia
gh pr create -R https://github.com/gaia-react/gaia.git
gh pr create -R git@github.com:gaia-react/gaia.git
gh -R gaia-react/gaia pr create --title t
gh --repo=gaia-react/gaia pr create --draft
SPELLINGS

  rm -f "$(edge_file)"
  while IFS= read -r create_command; do
    run_hook "$create_command" "https://github.com/x/y/pull/99"
    check_no_pr_edge "$create_command"
  done <<'SPELLINGS'
gh pr create -R gaia-react/other --title t
gh pr create -R other/gaia --title t
gh pr create -R ghe.example.com/gaia-react/gaia
gh -R x/y pr create --title t
gh --repo=x/y pr create
gh pr create -dR x/y --title t
gh -R gaia-react/gaia pr create -R x/y
SPELLINGS
}

# check_edge LABEL CHILD: the ledger holds exactly the one edge from CHILD.
check_edge() {
  [ "$(jq -sc '[.[] | .child]' "$(edge_file)" 2>/dev/null)" = "[\"$2\"]" ] \
    || { echo "case $1: want $2, ledger is $(cat "$(edge_file)" 2>/dev/null)"; return 1; }
}

# start_edge_case BRANCH: a fresh repository with origin gaia-react/gaia.
start_edge_case() {
  build_repo
  cd "$REPO" || return 1
  unset GAIA_USAGE_HOOKS_DISABLE
  git remote add origin https://github.com/gaia-react/gaia.git
  git checkout -b "$1" --quiet
}

# A create prints its URL alone on a line. Another command's link, whether a
# comment's or one mentioned in its output, is never the create's.
@test "beside another gh command only a URL alone on its line is the create's, and a create that prints none writes no edge" {
  local pull=https://github.com/gaia-react/gaia/pull label body create_command stdout_text
  start_edge_case feat/bare-url

  run_hook "gh issue view 7 && gh pr create --draft" "see $pull/3 for more"$'\n'"$pull/15"
  check_edge mentioned-link pr:15

  # The bare link is the view's; the create's own line was rewritten or dropped.
  for create_command in "gh pr create --fill | sed 's/^/Created: /'" \
    "gh pr create --fill 2>&1 | sed 's/^/Created: /'" \
    "gh pr create --fill 2>&1 | tail -1 | sed 's/^/Created: /'" \
    'gh pr create --fill | grep -oE "[0-9]+$"' \
    'gh pr create --fill | grep -q github' \
    'gh pr create --fill | grep --quiet github' \
    'gh pr create --fill | grep --line-number github' \
    'gh pr create --fill &>/dev/null'; do
    rm -f "$(edge_file)"
    # `gh issue view` leaves only the pipe's own reading to drop the link.
    run_hook "$create_command; gh issue view 5" "Created: $pull/9"$'\n'"$pull/5"
    check_no_pr_edge "$create_command"
  done

  # These pipes leave the create's link alone on its line.
  for create_command in 'gh pr create --fill 2>&1 | tail -1' 'gh pr create --fill |& tee out.txt | grep https' \
    "gh pr create --fill 2>&1 | grep -oE 'https://github.com/[^ ]+'"; do
    rm -f "$(edge_file)"
    run_hook "gh pr list && $create_command" "$pull/9"
    check_edge "$create_command" pr:9
  done

  # The other `gh` is a word in the title or a command that prints no link, or
  # the `>` is quoted text, so the create's edge is recorded.
  for create_command in 'url=$(gh pr create --title "fix: the gh guard"); echo "PR: $url"' \
    'gh auth status && gh pr create --fill > out.txt; cat out.txt' \
    'gh auth status && url=$(gh pr create --fill); echo "$url"' \
    'gh pr list && gh pr create --title t --body "> a quoted note"'; do
    rm -f "$(edge_file)"
    stdout_text="$pull/9"
    [[ $create_command != url=* ]] || stdout_text="PR: $pull/9"
    run_hook "$create_command" "$stdout_text"
    check_edge "$create_command" pr:9
  done

  while IFS='|' read -r label create_command stdout_text; do
    rm -f "$(edge_file)"
    reset_cache
    run_hook "$create_command" "$pull/$stdout_text"
    check_status_zero "$label"
    check_no_pr_edge "$label"
    check_breadcrumb_for "$label" feat/bare-url
  done <<'CASES'
web-after-comment|gh pr comment 5 --body x && gh pr create --fill --web|5#issuecomment-1
web-after-view|gh pr view 5 --json url -q .url && gh pr create --fill --web|5
redirected-after-view|gh pr view 5 --json url -q .url && gh pr create --fill >out.txt|5
CASES

  rm -f "$(edge_file)"
  run_hook 'prev=$(gh pr view 12 --json url -q .url); new=$(gh pr create --draft --fill); echo "$prev $new"' "$pull/12 $pull/18"
  check_no_pr_edge two-substitutions
  check_breadcrumb_for two-substitutions feat/bare-url

  reset_cache
  run_hook 'prev=$(gh pr view 12 --json url -q .url); new=$(gh pr create --draft --fill); echo "$prev"' "$pull/12"
  check_no_pr_edge one-of-two-substitutions
  check_breadcrumb_for one-of-two-substitutions feat/bare-url

  for create_command in 'gh pr view 5 --json url -q .url && (gh pr create --fill --web)' \
    'gh pr view 5 --json url -q .url && (gh pr create --fill -w)' \
    'gh pr view 5 --json url -q .url && (gh pr create --fill --dry-run)'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "$pull/5"
    check_no_pr_edge "$create_command"
  done

  rm -f "$(edge_file)"
  run_hook 'gh pr list && (gh pr create --fill | cat)' "$pull/9"
  check_edge grouped-pipe pr:9

  # `grep -w` in the create's pipeline is not gh's `--web`.
  rm -f "$(edge_file)"
  run_hook 'gh pr list && gh pr create --fill | grep -w https' "$pull/9"
  check_edge grep-word-beside-list pr:9

  # A browser or preview create has no URL of its own, so a lone link is
  # another command's even with no other gh command in the call.
  for create_command in 'gh pr create --fill --web && git log -1' \
    'gh pr create --fill --dry-run && git log -1' 'gh pr create --fill 2>&1 -w && git log -1'; do
    rm -f "$(edge_file)"
    reset_cache
    run_hook "$create_command" "See $pull/5"
    check_no_pr_edge "$create_command"
    check_breadcrumb_for "$create_command" feat/bare-url
  done

  # The create may have failed behind a masked exit status, leaving only the
  # other command's link.
  for create_command in 'gh pr edit 5 --add-label x; gh pr create --draft --fill | tail -1' \
    'gh pr edit 5 --add-label x && gh pr create --draft --fill || true' \
    'gh pr create --draft --fill; gh pr view 5 --json url -q .url' \
    'gh api repos/o/r/pulls/5 -q .html_url; gh pr create --draft --fill 2>&1 | cat'; do
    rm -f "$(edge_file)"
    reset_cache
    run_hook "$create_command" "$pull/5"
    check_no_pr_edge "$create_command"
    check_breadcrumb_for "$create_command" feat/bare-url
  done

  # An `&&` chain fails with the create, so the lone link is the create's.
  rm -f "$(edge_file)"
  run_hook 'gh pr edit 5 --add-label x && gh pr create --draft --fill 2>&1 && echo done' "$pull/9"
  check_edge chained pr:9

  # The link may come from a substitution in an unquoted heredoc body, from a body
  # a shell is handed, or from a command that only mentions a create.
  for create_command in $'gh pr create --fill --web; echo "$(cat <<EOF\nPrev $(gh pr view 5 --json url -q .url)\nEOF\n)"' \
    $'echo "$(cat <<EOF\nPrev $(gh pr view 5 --json url -q .url)\nEOF\n)"; url=$(gh pr create --fill)' \
    $'GH_TOKEN="$t" bash -c "$(cat <<\'EOF\'\ngh pr view 5 --json url -q .url\nEOF\n)"; gh pr create --fill --web' \
    $'echo "$(cat <<\'EOF\'\ngh pr view 5\nEOF\n)" | bash; url=$(gh pr create --fill)' \
    $'bash -c "git commit -m $(cat <<\'EOF\'\nx; gh pr view 5\nEOF\n)"; url=$(gh pr create --fill)' \
    $'git commit -m "docs; gh pr create guard" -m "$(cat <<\'EOF\'\nUse gh pr view.\nEOF\n)" && gh auth status && cat log.txt'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "Prev $pull/5"
    check_no_pr_edge "$create_command"
  done

  # A preview prints the body, and its link names another pull request.
  rm -f "$(edge_file)"
  run_hook 'out=$(gh pr create --fill --dry-run); echo "$out"' $'Would have created a Pull Request with:\nbody:\n'"$pull/5"
  check_no_pr_edge preview

  # Body text is data, however its quotes and pipes read.
  body=$'"$(cat <<\'EOF\'\nThe guard skipped "gh pr list | head" after `accents`.\nEOF\n)"'
  for create_command in "gh pr create --body $body" "url=\$(gh pr create --body $body); echo \"\$url\"" \
    "gh pr create --body $body > out.txt; cat out.txt" "gh auth status && url=\$(gh pr create --body $body)" \
    "url=\$(gh -R gaia-react/gaia pr create --title 'fix(bash): x' --body $body)" \
    "bash check.sh && url=\$(gh pr create --body $body)" "GH_TOKEN=\$(gh auth token) gh pr create --body $body" \
    'gh pr create --title "add --dry-run flag" --body x; git push --dry-run' 'url=$(gh pr create --title "add --dry-run flag")' \
    'gh pr create --fill | grep -w https' \
    $'url=$(gh pr create --body "$(cat <<EOF\nRun \\`gh pr view\\`.\nEOF\n)")'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "$pull/9"
    check_edge "$create_command" pr:9
  done
}

# A query whose output holds no pull request URL says nothing about the create's
# line, a URL shown once per command is both commands', and a create read at top
# level prints its URL alone or not at all.
@test "a query printing no pull request URL or the create's own keeps the edge, and a redirected or failed create takes no mid-line link" {
  local pull=https://github.com/gaia-react/gaia/pull create_command stdout_text
  start_edge_case feat/queries

  while IFS='~' read -r create_command stdout_text; do
    rm -f "$(edge_file)"
    # `;` in a row stands for the newline between two commands.
    run_hook "${create_command//;/$'\n'}" "$(printf '%b' "${stdout_text//PULL/$pull}")"
    check_edge "$create_command" pr:9
  done <<'CASES'
gh pr list --head feat/x --json number && gh pr create --draft 2>&1 | tail -1~[]\nPULL/9
gh pr create --draft --fill; gh pr view --json number,title~PULL/9\n{"number":9}
gh pr create --draft --fill; gh run list --json url~PULL/9\n[]
gh pr create --draft --fill; gh pr edit --add-label x~PULL/9\nPULL/9
gh pr create --draft --fill; gh pr view --json url -q .url~PULL/9\nPULL/9
gh pr create --fill > out.txt && cat out.txt~PULL/9
gh pr create --draft --fill; gh pr view --json number,url,state~PULL/9\n{"number":9,"url":"PULL/9"}
gh pr list --head feat/x --json number,url && gh pr create --draft --fill 2>&1 | tail -1~[]\nPULL/9
gh pr create --draft --fill; gh api repos/o/r/issues/9/labels -f labels[]=x~PULL/9\n[]
gh pr create --draft --fill; gh api repos/o/r/labels --jq '.[0].name'~PULL/9\nbug
gh pr create --draft --fill; gh pr edit 9 --add-label x >/dev/null~PULL/9
gh pr create --draft --fill; gh pr edit --add-label x &>/dev/null~PULL/9
gh pr create --draft --fill; git log -1 --oneline~PULL/9\nabc1234 fix
CASES

  # A later command that is not a top-level gh query can print the link alone.
  for create_command in 'gh pr create --draft --fill; git log -1 --format=%b' \
    'gh pr create --fill > out.txt && git log -1 --format=%b' \
    'gh pr create --fill; cat notes.txt' \
    'gh pr create --fill; prev=$(gh pr view 5 --json url -q .url); echo "$prev"'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "$pull/5"
    check_no_pr_edge "$create_command"
  done

  # One line, and the other command's `--json` list can print a pull request URL.
  for create_command in $'gh pr create --draft --fill\ngh pr view 5 --json=number,url -q .url' \
    $'gh pr create --draft --fill\ngh pr view 5 --json "$fields" -q .url' \
    $'gh pr create --draft --fill\ngh issue view 7 --json closedByPullRequestsReferences -q ".closedByPullRequestsReferences[].url"'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "$pull/5"
    check_no_pr_edge "$create_command"
  done

  for create_command in 'gh pr create --fill > out.txt && git log -1' 'gh pr create --fill; git log -1'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "Follow-up to $pull/5"
    check_no_pr_edge "$create_command"
  done
}

@test "a create in a subshell or brace group is read, and an environment prefix does not hide another gh command" {
  local create_command
  start_edge_case feat/grouped
  for create_command in 'gh pr view --json url 2>/dev/null || (gh pr create --draft --fill)' \
    'gh pr view --json url 2>/dev/null || { gh pr create --draft --fill; }'; do
    rm -f "$(edge_file)"
    reset_cache
    run_hook "$create_command" "https://github.com/gaia-react/gaia/pull/16"
    check_edge "$create_command" pr:16
    check_breadcrumb_for "$create_command" feat/grouped
  done

  rm -f "$(edge_file)"
  run_hook $'GH_PAGER=cat gh pr comment 5 --body "steps:\ngh pr create --draft"' "https://github.com/gaia-react/gaia/pull/5"
  check_no_pr_edge environment-prefix
}

# Misreading one of these mentions makes a later command's -R read as gh's, or
# hides the create's own flag by cutting the statement short.
@test "a quoted mention of the verb or of a heredoc opener neither drops the edge nor hides the create's own repo flag" {
  local body create_command
  start_edge_case feat/mentions
  body=$'"$(cat <<\'EOF\'\nsay "hi; then\nEOF\n)"'
  for create_command in 'gh pr create --body "adds a gh pr create guard" && cp -R dist out' \
    'git commit -m "adds a gh pr create guard" && gh pr create --fill && cp -R dist out' \
    "gh pr create --title 'use \$(cat << here' --body $body && cp -R dist out" \
    "gh pr create --title \"use \\\$(cat << here\" --body $body && cp -R dist out" \
    $'gh pr create --body "$(cat <<-EOF\n\tsay "hi; then\n\tEOF\n)" && cp -R dist out' \
    'tag=$(gh -R cli/cli release view); url=$(gh pr create --fill); echo "$url"'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "https://github.com/gaia-react/gaia/pull/19"
    check_edge "$create_command" pr:19
  done

  rm -f "$(edge_file)"
  for create_command in 'gh pr create --body "adds a gh pr create guard; x" --repo up/repo' \
    'git commit -m "add gh pr create guard" && gh pr create --body "x; y" --repo up/repo' \
    'gh auth status; bash -c "gh pr create --repo up/repo"' \
    "gh pr create --title 'use \$(cat << here' --body $body --repo up/repo"; do
    run_hook "$create_command" "https://github.com/up/repo/pull/9"
    check_no_pr_edge "$create_command"
  done
}

@test "without the repository matcher the breadcrumb is still written and no edge is" {
  stage_hook_repo
  cp "$REPO_ROOT"/.gaia/scripts/*.sh "$REPO/.gaia/scripts/"
  cd "$REPO"
  unset GAIA_USAGE_HOOKS_DISABLE

  # Control: the staged repository records an edge while the matcher is there.
  git checkout -b feat/matcher --quiet
  run_staged_hook "gh pr create --fill" "https://github.com/gaia-react/gaia/pull/6"
  check_silent matcher-present
  check_edge matcher-present pr:6

  rm -f "$REPO/.gaia/scripts/gh-repository-lib.sh" "$(edge_file)"
  git checkout -b feat/no-matcher --quiet
  run_staged_hook "gh pr create --fill" "https://github.com/gaia-react/gaia/pull/7"
  check_silent matcher-absent
  check_breadcrumb_for matcher-absent feat/no-matcher
  check_no_pr_edge matcher-absent
}

# The scanner reports byte offsets. A walk that sliced by characters would stop
# before a create after multibyte text. The earlier gh command, one that can
# print a pull request URL, would then make the create read as quoted text, so no
# edge would be recorded.
@test "a create after multibyte text is still read in a UTF-8 locale" {
  local multibyte_text
  build_repo
  cd "$REPO"
  unset GAIA_USAGE_HOOKS_DISABLE
  git checkout -b feat/multibyte --quiet
  printf -v multibyte_text 'é%.0s' {1..300}
  use_utf8_locale

  run_hook "gh pr list && echo $multibyte_text && gh pr create --title t" "https://github.com/x/y/pull/90"

  check_status_zero multibyte
  [ "$(jq -sc '[.[] | .child]' "$(edge_file)" 2>/dev/null)" = '["pr:90"]' ]
}

# The registration runs the hook on every gh call, so quoted text in another gh
# command can arm it; an earlier command's repo flag says nothing about the create.
@test "a create quoted in another gh command records nothing, and another command's repo flag does not block a create" {
  local quoted_command
  start_edge_case feat/quoted-gh

  for quoted_command in $'gh pr edit 12 --body "steps:\ngh pr create --draft"' \
    'gh pr comment 12 --body "rebase && gh pr create --draft"' \
    $'gh pr edit 12 --body "$(cat <<\'EOF\'\nsteps:\ngh pr create --draft\nEOF\n)"'; do
    run_hook "$quoted_command" "https://github.com/gaia-react/gaia/pull/12"
    check_status_zero "$quoted_command"
    check_no_pr_edge "$quoted_command"
    check_no_breadcrumb "$quoted_command"
  done

  run_hook "gh pr comment 5 --body 'rebased' && gh pr create --draft --title t" \
    $'https://github.com/gaia-react/gaia/pull/5#issuecomment-1\nhttps://github.com/gaia-react/gaia/pull/14'
  check_status_zero two-pull-requests
  check_edge two-pull-requests pr:14
  rm -f "$(edge_file)"

  run_hook "gh -R x/y issue view 5 && gh pr create --draft" "https://github.com/gaia-react/gaia/pull/13"
  check_status_zero earlier-flag
  [ "$(jq -sc '[.[] | .child]' "$(edge_file)")" = '["pr:13"]' ] \
    || { echo "case earlier-flag: ledger is $(cat "$(edge_file)")"; return 1; }
}

# The top-level read does not enter a substitution, so a create there records
# only when no top-level gh command could have printed the URL.
@test "a create the top-level read does not see records alone, not beside a gh command that can print a pull request URL, and not when its prefix flag names another repository" {
  local create_command
  start_edge_case feat/substitution

  run_hook 'PR_URL=$(gh pr create --draft --title t) && echo "$PR_URL"' \
    "https://github.com/gaia-react/gaia/pull/14"
  check_status_zero alone
  [ "$(jq -sc '[.[] | .child]' "$(edge_file)" 2>/dev/null)" = '["pr:14"]' ] \
    || { echo "case alone: no edge"; return 1; }
  check_breadcrumb_for alone feat/substitution

  rm -f "$(edge_file)"
  for create_command in 'url=$(gh -R upstream/repo pr create --title t --body b) && echo "$url"' \
    'git commit -m "hook; gh pr create was dropped" && gh pr view --json url' \
    $'gh pr comment 5 --body-file - <<\'E\'\nPush, then gh pr create --draft\nE' \
    'url=$(gh pr create --fill) && gh pr list --json url'; do
    run_hook "$create_command" "https://github.com/gaia-react/gaia/pull/5"
    check_status_zero "$create_command"
    check_no_pr_edge "$create_command"
  done
}

# The pull request URL may be another command's, so no edge is written, but the
# session still opened a pull request from this branch and keeps the proof.
@test "a create in a substitution beside another gh command keeps the ownership breadcrumb" {
  start_edge_case feat/owned

  run_hook 'PR_URL=$(gh pr create --draft --fill) && gh pr view "$PR_URL"' \
    "url: https://github.com/gaia-react/gaia/pull/14"
  check_status_zero substitution-beside-view
  check_breadcrumb_for substitution-beside-view feat/owned
  check_no_pr_edge substitution-beside-view
}

@test "a repo flag stops the edge only in the create's own statement" {
  local create_command
  start_edge_case feat/later-flag

  for create_command in 'gh pr create --draft --fill && ls -laR dist' \
    'gh pr create --draft --fill; grep -R TODO app' \
    'url=$(gh pr create --draft --fill) && cp -R dist out' \
    'gh pr create --draft --fill 2>&1; cp -R dist out' \
    'gh pr create --draft --fill 2>&1 | tail -1; grep -R TODO app' \
    'url=$(gh pr create --draft --fill 2>&1); cp -R dist out; echo "$url"' \
    'gh pr create --draft --fill 2>&1 1>&2; cp -R dist out' \
    'git push &>push.log; url=$(gh pr create --draft --fill); cp -R dist out'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "https://github.com/gaia-react/gaia/pull/15"
    check_status_zero "$create_command"
    [ "$(jq -sc '[.[] | .child]' "$(edge_file)" 2>/dev/null)" = '["pr:15"]' ] \
      || { echo "case $create_command: no edge"; return 1; }
  done

  # The create's own flag after a body the command scanner cannot read through.
  rm -f "$(edge_file)"
  create_command=$'gh pr create --body "$(cat <<\'E\'\nsay "hi; then && done\nE\n)" -R upstream/repo'
  run_hook "$create_command" "https://github.com/upstream/repo/pull/812"
  check_status_zero flag-after-heredoc
  check_no_pr_edge flag-after-heredoc

  for create_command in 'gh pr create --title t 2>&1 -R upstream/repo' \
    'gh pr create --title t 2>&1 1>&2 -R upstream/repo; cp -R dist out' \
    'gh pr create --title t <&3 -R upstream/repo && ls'; do
    rm -f "$(edge_file)"
    run_hook "$create_command" "https://github.com/upstream/repo/pull/812"
    check_status_zero "$create_command"
    check_no_pr_edge "$create_command"
  done
}

# A `gh pr create` line in a heredoc body or a quoted message ahead of the real
# create must not be the statement whose repo flag is read.
@test "a create mentioned in data ahead of the real one does not hide its repo flag" {
  local create_command
  start_edge_case feat/mentioned

  for create_command in \
    $'cat > body.md <<\'EOF\'\nThen gh pr create\nEOF\ngh pr create --repo upstream/repo --draft --body-file body.md' \
    $'git commit -m "steps:\ngh pr create --draft\n" && gh pr create --repo upstream/repo'; do
    run_hook "$create_command" "https://github.com/upstream/repo/pull/812"
    check_status_zero "$create_command"
    check_no_pr_edge "$create_command"
  done
}

# Claude's usual create shape: the body arrives through a `$(cat <<` heredoc,
# whose quotes and separators must not decide where the statement ends.
@test "a later command's repo flag after a heredoc body does not stop the edge" {
  local create_command
  start_edge_case feat/heredoc-later-flag

  create_command=$'gh pr create --draft --title t --body "$(cat <<\'EOF\'\nsay "hi; then gh pr create -R x/y\nEOF\n)" && cp -R dist out'
  run_hook "$create_command" "https://github.com/gaia-react/gaia/pull/16"
  check_status_zero heredoc-body
  [ "$(jq -sc '[.[] | .child]' "$(edge_file)" 2>/dev/null)" = '["pr:16"]' ]
}

# A `<<-` terminator may be tab-indented: a collapse that missed it would run on
# to a later heredoc's terminator and erase the commands between.
@test "a tab-indented <<- heredoc does not hide a later create's repo flag" {
  local create_command
  start_edge_case feat/dash-heredoc

  create_command=$'gh pr edit 1 --body "$(cat <<-EOF\n\tx\n\tEOF\n)" && gh pr create --repo upstream/repo --body "$(cat <<EOF\ny\nEOF\n)"'
  run_hook "$create_command" "https://github.com/upstream/repo/pull/812"
  check_status_zero dash-heredoc
  check_no_pr_edge dash-heredoc
}

# The seam (GAIA_USAGE_HOOKS_DISABLE) keeps the real ledger untouched while the
# breadcrumb still lands; an unwritable breadcrumb cache must not take the edge
# down with it.
@test "an unwritable breadcrumb cache never drops the edge, and the test seam keeps the edge unwritten" {
  build_repo
  cd "$REPO"

  git checkout -b feat/seam --quiet
  run_hook "gh pr create --title x --body y" "https://github.com/gaia-react/gaia/pull/79"
  check_status_zero seam
  [ ! -e "$(edge_file)" ] || { echo "case seam: an edge was written"; return 1; }
  check_breadcrumb_for seam feat/seam

  reset_cache
  unset GAIA_USAGE_HOOKS_DISABLE
  git checkout -b feat/edge --quiet
  : >"$BATS_TEST_TMPDIR/not-a-dir"
  export GAIA_GH_ARTIFACT_CACHE_DIRECTORY="$BATS_TEST_TMPDIR/not-a-dir/cache"
  run_hook "gh pr create --title x --body y" "https://github.com/gaia-react/gaia/pull/78"
  check_status_zero unwritable-cache
  [ "$(jq -sc '[.[] | [.child, .parent]]' "$(edge_file)")" = '[["pr:78","branch:feat/edge"]]' ] \
    || { echo "case unwritable-cache: ledger is $(cat "$(edge_file)")"; return 1; }
  check_no_breadcrumb unwritable-cache
}

@test "an allowed gh pr create form still writes the breadcrumb" {
  # shellcheck source=../helpers/gh-allow-list.sh
  . "$REPO_ROOT/.gaia/tests/helpers/gh-allow-list.sh"
  gh_command_is_allowed 'gh pr create --title x --body y'
  build_repo
  cd "$REPO"
  git checkout -b feat/x --quiet
  run_hook "gh pr create --title x --body y" "https://github.com/gaia-react/gaia/pull/712"
  [ "$status" -eq 0 ]
  [ -f "$(breadcrumb_path feat/x)" ]
}
