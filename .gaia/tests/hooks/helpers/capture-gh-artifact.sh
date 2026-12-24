# shellcheck shell=bash
# Fixtures for capture-gh-artifact.bats. Its setup sources this after setting
# REPO_ROOT and HELPERS, then calls capture_fixture_setup.

capture_fixture_setup() {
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

# Scaffolds a tmp git repo with the real lib copied in at its repo-relative
# path, so the hook's `source .gaia/scripts/gh-artifact-lib.sh` resolves.
# Also copies audit-key-lib.sh beside it: gaia_gh_artifact_path sources it via
# BASH_SOURCE (the same idiom gaia_gh_artifact_cache_directory uses for
# main-root-lib.sh), so without its sibling present the hook's own internal
# source would fail and no breadcrumb would ever be written, breaking every
# "writes the breadcrumb" test for a reason unrelated to what they mean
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
# a second, potentially-drifting copy of the encoding rule in the suite.
breadcrumb_path() {
  local branch="$1"
  # shellcheck disable=SC1090,SC1091
  source "$REPO_ROOT/.gaia/scripts/audit-key-lib.sh"
  printf '%s/gh-artifact-pr.%s.json' "$CACHE" "$(gaia_key_slug "$branch")"
}

# any_breadcrumb_exists: true iff ANY gh-artifact-pr*.json breadcrumb sits in
# $CACHE, regardless of its branch-slug. The "should not write" tests
# assert no breadcrumb was written at all, not merely that one specific keyed
# name is absent, so this is a stronger and simpler check than reconstructing
# an exact expected filename for every negative case (several of which never
# check out a named branch at all).
any_breadcrumb_exists() {
  compgen -G "$CACHE/gh-artifact-pr*.json" >/dev/null 2>&1
}

reset_cache() {
  rm -f "$CACHE"/gh-artifact-pr*.json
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

edge_file() { printf '%s/.gaia/local/telemetry/links.jsonl' "$REPO"; }

# start_edge_case BRANCH: a fresh repository with origin gaia-react/gaia.
start_edge_case() {
  build_repo
  cd "$REPO" || return 1
  unset GAIA_USAGE_HOOKS_DISABLE
  git remote add origin https://github.com/gaia-react/gaia.git
  git checkout -b "$1" --quiet
}
