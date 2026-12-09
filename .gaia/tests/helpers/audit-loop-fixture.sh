#!/usr/bin/env bash
# Shared bats fixture for the gate suites: a repository with a `main` branch
# and an `origin` remote, a feature branch, and line-level file builders.
# Sourced from a suite's `setup()`:
#
#   . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
#
# Everything lands under $BATS_TEST_TMPDIR; alf_init refuses without it. The
# hook suites read this helper and never edit it.
#
# Times are minutes after a fixed epoch (alf_time), applied with `touch -t`,
# so one file is newer than another by a whole minute on every filesystem and
# at every find(1) precision.
#
# Variables set: ALF_ROOT (physical repo root, also the main checkout),
# ALF_ORIGIN, ALF_BRANCH (raw), ALF_NORMALIZED_BRANCH (normalized branch),
# ALF_COMMIT and ALF_TREE (HEAD after alf_commit).

# alf_git <args...>: git in the fixture repo with a fixed identity.
alf_git() {
  git -C "$ALF_ROOT" -c user.email=gaia-test@example.com -c user.name="GAIA Test" -c commit.gpgsign=false "$@"
}

# alf_build_template: from setup_file, build the alf_init fixture once under
# $BATS_FILE_TMPDIR/alf-template and export ALF_TEMPLATE_ROOT, so each later
# alf_init copies it instead of rebuilding.
alf_build_template() {
  [ -n "${BATS_FILE_TMPDIR:-}" ] || { printf 'alf_build_template: BATS_FILE_TMPDIR is unset\n' >&2; return 1; }
  local template_directory="$BATS_FILE_TMPDIR/alf-template"
  mkdir -p "$template_directory" || return 1
  ( BATS_TEST_TMPDIR="$template_directory" ALF_TEMPLATE_ROOT="" alf_init ) || return 1
  export ALF_TEMPLATE_ROOT="$template_directory"
}

# alf_init: build origin plus a repo on `main` holding base.txt (20 lines), or
# copy it from the alf_build_template fixture when one exists.
alf_init() {
  [ -n "${BATS_TEST_TMPDIR:-}" ] || { printf 'alf_init: BATS_TEST_TMPDIR is unset\n' >&2; return 1; }
  local repo="$BATS_TEST_TMPDIR/repo" i
  ALF_ORIGIN="$BATS_TEST_TMPDIR/origin.git"
  if [ -n "${ALF_TEMPLATE_ROOT:-}" ] && [ -d "$ALF_TEMPLATE_ROOT/repo" ]; then
    cp -Rp "$ALF_TEMPLATE_ROOT/repo" "$repo" || return 1
    cp -Rp "$ALF_TEMPLATE_ROOT/origin.git" "$ALF_ORIGIN" || return 1
    ALF_ROOT="$(cd "$repo" && pwd -P)" || return 1
    # The origin URL is the one absolute path in the fixture: re-point it, or
    # a push lands in the shared template. A copy has new inodes, so refresh
    # the index or plumbing sees every tracked file as modified.
    alf_git remote set-url origin "$ALF_ORIGIN" || return 1
    alf_git update-index -q --refresh >/dev/null 2>&1 || true
    return 0
  fi
  git init -q --bare -b main "$ALF_ORIGIN" || return 1
  git init -q -b main "$repo" || return 1
  ALF_ROOT="$(cd "$repo" && pwd -P)" || return 1
  : >"$ALF_ROOT/base.txt"
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do printf 'base %s\n' "$i" >>"$ALF_ROOT/base.txt"; done
  printf '.gaia/\n' >"$ALF_ROOT/.gitignore"
  alf_git add -A && alf_git commit -q -m base || return 1
  alf_git remote add origin "$ALF_ORIGIN" && alf_git push -q origin main 2>/dev/null || return 1
  alf_git fetch -q origin && alf_git remote set-head origin main >/dev/null || return 1
  mkdir -p "$ALF_ROOT/.gaia/local/audit"
}

# alf_branch <raw-name>: cut and check out a feature branch from main.
alf_branch() {
  ALF_BRANCH="$1"
  alf_git checkout -q -b "$1" || return 1
  ALF_NORMALIZED_BRANCH="${1#worktree-}"
  ALF_NORMALIZED_BRANCH="${ALF_NORMALIZED_BRANCH//+//}"
}

# alf_set_line <path> <line> <text>: set one line, padding the file to it.
alf_set_line() {
  local file_path="$ALF_ROOT/$1" line_number="$2" text="$3" have
  mkdir -p "${file_path%/*}"
  [ -f "$file_path" ] || : >"$file_path"
  have="$(wc -l <"$file_path" | tr -d ' ')"
  while [ "$have" -lt "$line_number" ]; do
    have=$((have + 1))
    printf 'pad %s\n' "$have" >>"$file_path"
  done
  awk -v line_number="$line_number" -v replacement_text="$text" 'NR == line_number { print replacement_text; next } { print }' "$file_path" >"$file_path.alf" && mv "$file_path.alf" "$file_path"
}

# alf_fill <path> <count> <tag>: write <count> fresh lines `<tag> <i>`.
alf_fill() {
  local file_path="$ALF_ROOT/$1" i=1
  mkdir -p "${file_path%/*}"
  : >"$file_path"
  while [ "$i" -le "$2" ]; do printf '%s %s\n' "$3" "$i" >>"$file_path"; i=$((i + 1)); done
}

# alf_commit [message]: commit everything; sets ALF_COMMIT and ALF_TREE.
alf_commit() {
  alf_git add -A && alf_git commit -q -m "${1:-change}" || return 1
  ALF_COMMIT="$(alf_git rev-parse HEAD)"
  ALF_TREE="$(alf_git rev-parse 'HEAD^{tree}')"
}

# alf_time <minutes>: a `touch -t` stamp that many minutes after the epoch.
alf_time() {
  printf '20260101%02d%02d\n' $(($1 / 60)) $(($1 % 60))
}
