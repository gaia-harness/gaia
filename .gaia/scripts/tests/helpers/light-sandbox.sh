#!/usr/bin/env bash
# Shared bats sandbox for the light-review routing suites: a scratch repository
# carrying copies of this checkout's audit machinery (.gaia/scripts,
# .claude/hooks, .claude/agents, .github/audit, the path classes and the version
# file) on `main`, an `origin` remote, and a feature branch, plus commit and
# catch-up builders. Sourced from a suite's `setup()`:
#
#   # shellcheck source=.gaia/scripts/tests/helpers/light-sandbox.sh
#   . "$REPO_ROOT/.gaia/scripts/tests/helpers/light-sandbox.sh"
#
# Everything lands under $BATS_TEST_TMPDIR; lsb_init refuses without it. No
# function here runs a git command against this checkout: the copies are
# plain file copies, and every git call names the sandbox.
#
# Variables set: LSB_ROOT (physical sandbox root, also its main checkout),
# LSB_ORIGIN, LSB_BRANCH, LSB_SLUG (the branch slug), LSB_HEAD and LSB_TREE
# (after any commit).
#
# `status` and `output` are bats' own, set by `run`, and the LSB_* variables
# set here are read by the suites, which the linter cannot see from here. The jq programs are single-quoted so their `$`
# names reach jq.
# shellcheck disable=SC2154,SC2016,SC2034

LSB_REPO_ROOT="$(cd "${BASH_SOURCE[0]%/*}/../../../.." && pwd)"

# lsb_git <args...>: git in the sandbox with a fixed identity.
lsb_git() {
  git -C "$LSB_ROOT" -c user.email=gaia-test@example.com -c user.name="GAIA Test" -c commit.gpgsign=false "$@"
}

_lsb_set_head() {
  LSB_HEAD="$(lsb_git rev-parse HEAD)" || return 1
  LSB_TREE="$(lsb_git rev-parse 'HEAD^{tree}')" || return 1
}

# lsb_build_templates [name...]: from setup_file, build each named sandbox
# flavor once under $BATS_FILE_TMPDIR/lsb-templates/<name> (plain, maintainer)
# and export LSB_TEMPLATE_ROOT so lsb_init copies instead of rebuilding.
lsb_build_templates() {
  [ -n "${BATS_FILE_TMPDIR:-}" ] || { printf 'lsb_build_templates: BATS_FILE_TMPDIR is unset\n' >&2; return 1; }
  local name template_directory
  export LSB_TEMPLATE_ROOT="$BATS_FILE_TMPDIR/lsb-templates"
  for name in "$@"; do
    template_directory="$LSB_TEMPLATE_ROOT/$name"
    mkdir -p "$template_directory" || return 1
    case "$name" in
      plain) ( BATS_TEST_TMPDIR="$template_directory" LSB_TEMPLATE_ROOT="" _lsb_build ) || return 1 ;;
      maintainer) ( BATS_TEST_TMPDIR="$template_directory" LSB_TEMPLATE_ROOT="" _lsb_build --maintainer ) || return 1 ;;
      *) printf 'lsb_build_templates: unknown flavor %s\n' "$name" >&2; return 1 ;;
    esac
  done
}

# lsb_from_template <name>: copy the sandbox under $LSB_TEMPLATE_ROOT/<name>
# into this test's BATS_TEST_TMPDIR. A suite makes a further template by
# building a sandbox with BATS_TEST_TMPDIR pointed at $LSB_TEMPLATE_ROOT/<name>
# in setup_file; templates are only ever copied, so no test sees another's
# writes. The origin URL is the one absolute path inside a sandbox, so it is
# re-pointed at the copy, or a push would land in the shared template.
lsb_from_template() {
  local template="$LSB_TEMPLATE_ROOT/$1"
  [ -d "$template/lsb-repo" ] || { printf 'lsb_from_template: no template %s\n' "$1" >&2; return 1; }
  cp -Rp "$template/lsb-repo" "$BATS_TEST_TMPDIR/lsb-repo" || return 1
  cp -Rp "$template/lsb-origin.git" "$BATS_TEST_TMPDIR/lsb-origin.git" || return 1
  LSB_ORIGIN="$BATS_TEST_TMPDIR/lsb-origin.git"
  LSB_ROOT="$(cd "$BATS_TEST_TMPDIR/lsb-repo" && pwd -P)" || return 1
  lsb_git remote set-url origin "$LSB_ORIGIN" || return 1
  # The copy has new inodes, so the index's stat data no longer matches; plumbing
  # that skips the refresh would otherwise see every tracked file as modified.
  lsb_git update-index -q --refresh >/dev/null 2>&1 || true
  LSB_BRANCH="feat/light-sandbox"
  LSB_SLUG="$(cat "$template/slug")" || return 1
  _lsb_set_head
}

# lsb_init [--maintainer]: the sandbox, copied from a setup_file template when
# one exists, built from scratch otherwise.
lsb_init() {
  [ -n "${BATS_TEST_TMPDIR:-}" ] || { printf 'lsb_init: BATS_TEST_TMPDIR is unset\n' >&2; return 1; }
  local flavor=plain
  [ "${1:-}" = "--maintainer" ] && flavor=maintainer
  if [ -n "${LSB_TEMPLATE_ROOT:-}" ] && [ -d "$LSB_TEMPLATE_ROOT/$flavor/lsb-repo" ]; then
    lsb_from_template "$flavor"
    return
  fi
  _lsb_build "$@"
}

_lsb_build() {
  [ -n "${BATS_TEST_TMPDIR:-}" ] || { printf 'lsb_init: BATS_TEST_TMPDIR is unset\n' >&2; return 1; }
  local repository="$BATS_TEST_TMPDIR/lsb-repo" relative
  LSB_ORIGIN="$BATS_TEST_TMPDIR/lsb-origin.git"
  git init -q --bare -b main "$LSB_ORIGIN" || return 1
  git init -q -b main "$repository" || return 1
  LSB_ROOT="$(cd "$repository" && pwd -P)" || return 1
  mkdir -p "$LSB_ROOT/.gaia" "$LSB_ROOT/.claude" "$LSB_ROOT/.github" || return 1
  for relative in .gaia/scripts .claude/hooks .claude/agents .github/audit; do
    cp -R "$LSB_REPO_ROOT/$relative" "$LSB_ROOT/$relative" || return 1
  done
  # The bats suites and their fixtures are most of .gaia/scripts by file count
  # and nothing under test reads them; every digest walk and commit in the
  # sandbox pays for each file it carries.
  rm -rf "$LSB_ROOT/.gaia/scripts/tests"
  mkdir -p "$LSB_ROOT/.gaia/audit" || return 1
  cp "$LSB_REPO_ROOT/.gaia/audit/path-classes.json" "$LSB_ROOT/.gaia/audit/path-classes.json" || return 1
  # The classifier reads `audited` globs from the protected set too
  # (ENFORCEMENT_PATHS arrives with .gaia/scripts above).
  cp "$LSB_REPO_ROOT/.gaia/autonomy-protected-paths.json" "$LSB_ROOT/.gaia/autonomy-protected-paths.json" || return 1
  cp "$LSB_REPO_ROOT/.gaia/VERSION" "$LSB_ROOT/.gaia/VERSION" || return 1
  printf '.gaia/local/\n' >"$LSB_ROOT/.gitignore"
  mkdir -p "$LSB_ROOT/apps/web/app"
  printf 'seed\n' >"$LSB_ROOT/apps/web/app/seed.md"
  printf '{"schemaVersion":1,"name":"web","stack":"web","globs":{"unitTests":[],"strictCandidates":[],"emergentTests":[],"preCommitSource":[],"doctorConfigs":[],"dependencyManifests":[]},"wiki":{"sourcePaths":[],"inventoryPaths":[],"flowPaths":[]}}\n' >"$LSB_ROOT/apps/web/gaia.package.json"
  if [ "${1:-}" = "--maintainer" ]; then
    mkdir -p "$LSB_ROOT/.claude/rules/maintainers"
    printf '# maintainer repository marker\n' >"$LSB_ROOT/.claude/rules/maintainers/harness-triage-threshold.md"
  fi
  lsb_git add -A && lsb_git commit -q -m base || return 1
  lsb_git remote add origin "$LSB_ORIGIN" && lsb_git push -q origin main 2>/dev/null || return 1
  lsb_git fetch -q origin || return 1
  LSB_BRANCH="feat/light-sandbox"
  lsb_git checkout -q -b "$LSB_BRANCH" || return 1
  # Local callers read the branch's audit base from this cache instead of asking
  # GitHub, so no suite reaches a real `gh`.
  lsb_git config "branch.$LSB_BRANCH.gaia-audit-base" main || return 1
  # shellcheck source=/dev/null
  LSB_SLUG="$(. "$LSB_ROOT/.gaia/scripts/audit-key-lib.sh" && gaia_branch_slug "$LSB_ROOT")" || return 1
  mkdir -p "$LSB_ROOT/.gaia/local/audit"
  # One commit on the branch, so a branch straight after lsb_init has a delta
  # of its own; lsb_main_base_begin and lsb_main_base_end replace it.
  lsb_commit apps/web/app/branch-start.md "branch start" || return 1
  printf '%s' "$LSB_SLUG" >"$BATS_TEST_TMPDIR/slug"
}

# lsb_strip_maintainer_only: remove every maintainer-only region from the
# sandbox's tracked files and the maintainer rule directory, as a release
# would, and commit the result.
lsb_strip_maintainer_only() {
  # The marker name is assembled from two halves so this file never carries a
  # marker line of its own for a marker scanner to pair up.
  local file marker="gaia:""maintainer-only"
  while IFS= read -r -d '' file; do
    grep -q "$marker:start" "$LSB_ROOT/$file" 2>/dev/null || continue
    awk -v marker="$marker" '
      function opens(line) { return index(line, "# " marker ":start") || index(line, "<!-- " marker ":start -->") }
      function closes(line) { return index(line, "# " marker ":end") || index(line, "<!-- " marker ":end -->") }
      !inside && opens($0) && closes($0) { next }
      !inside && opens($0) { inside = 1; next }
      inside && closes($0) { inside = 0; next }
      !inside { print }
    ' "$LSB_ROOT/$file" >"$LSB_ROOT/$file.lsb" && cat "$LSB_ROOT/$file.lsb" >"$LSB_ROOT/$file" && rm -f "$LSB_ROOT/$file.lsb" || return 1
  done < <(lsb_git ls-files -z)
  rm -rf "$LSB_ROOT/.claude/rules/maintainers"
  lsb_git add -A && lsb_git commit -q -m "strip maintainer-only" || return 1
  _lsb_set_head
}

# lsb_commit <path> <text>: write <text> as the whole file and commit it.
lsb_commit() {
  mkdir -p "$(dirname "$LSB_ROOT/$1")" || return 1
  printf '%s\n' "$2" >"$LSB_ROOT/$1" || return 1
  lsb_git add -- "$1" && lsb_git commit -q -m "change $1" || return 1
  _lsb_set_head
}

# lsb_remove <path>: delete the tracked file and commit the deletion on the
# checked-out branch.
lsb_remove() {
  lsb_git rm -q -- "$1" && lsb_git commit -q -m "remove $1" || return 1
  _lsb_set_head
}

# lsb_main_base_begin: after lsb_init, check out `main`, so every later
# lsb_commit, lsb_remove, lsb_strip_maintainer_only or path-classes
# edit lands on the base and not in the branch's own delta. The router
# measures the whole merge-base..HEAD range, so the `branch-start`
# commit lsb_init makes on the branch would count; this pair replaces it.
lsb_main_base_begin() {
  lsb_git checkout -q main || return 1
  _lsb_set_head
}

# lsb_main_base_end: publish `main` to the sandbox origin, recreate the feature
# branch at main's tip with no commit of its own (the `branch-start` commit is
# gone), restore the branch's audit-base cache, and refresh LSB_HEAD and
# LSB_TREE. Returns non-zero unless the merge base of origin's main and HEAD
# is HEAD itself and the branch slug is unchanged. The caller then commits the
# branch's own changes with lsb_commit, one commit per file if it likes.
lsb_main_base_end() {
  local slug_before="$LSB_SLUG" slug_after merge_base
  lsb_git push -q origin main 2>/dev/null || return 1
  lsb_git fetch -q origin || return 1
  lsb_git checkout -q -B "$LSB_BRANCH" main || return 1
  lsb_git config "branch.$LSB_BRANCH.gaia-audit-base" main || return 1
  _lsb_set_head || return 1
  merge_base="$(lsb_git merge-base refs/remotes/origin/main HEAD)" || return 1
  [ "$merge_base" = "$LSB_HEAD" ] || return 1
  # shellcheck source=/dev/null
  slug_after="$(. "$LSB_ROOT/.gaia/scripts/audit-key-lib.sh" && gaia_branch_slug "$LSB_ROOT")" || return 1
  [ "$slug_after" = "$slug_before" ]
}

# lsb_catchup_init: retrofit the catch-up fixture onto the sandbox, so the base
# can gain commits that arrive through `refs/remotes/origin/main` and the branch
# can merge them. The helpers below keep LSB_HEAD and LSB_TREE current.
lsb_catchup_init() {
  # shellcheck source=.gaia/tests/helpers/catchup-fixture.sh
  . "$LSB_REPO_ROOT/.gaia/tests/helpers/catchup-fixture.sh" || return 1
  catchup_add_origin "$LSB_ROOT" main || return 1
  LSB_ORIGIN="$CATCHUP_ORIGIN"
}

# lsb_catchup_base_commit <path> <content-file-or-text>: commit on the base.
lsb_catchup_base_commit() {
  catchup_base_commit "$@"
}

# lsb_catchup_branch_commit <path> <content-file-or-text>: commit on the branch.
lsb_catchup_branch_commit() {
  catchup_branch_commit "$@" && _lsb_set_head
}

# lsb_catch_up [--no-commit]: merge the base into the branch with a merge
# commit, or leave the merge open for the caller to resolve.
lsb_catch_up() {
  catchup_merge_base "$@" && _lsb_set_head
}
