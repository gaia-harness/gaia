#!/usr/bin/env bash
# Whether the audit holds a pass of a .githooks/pre-commit check for the files
# being committed, so the hook need not repeat it. A pass holds across later
# changes proven to be only comments or docs.
#
# Usage: bash .gaia/scripts/audited-commit-check.sh <repo_root> <check> <package_path>
#
# The audit driver (`gaia audit run`) writes, right before its own commit, a
# file named for the tree it is about to commit, in the main checkout's
# protected audit folder. Each line is <check><TAB><package path>, with the
# check named as the package script the hook runs.
#
# Exit 0 only when that file holds the line for this tree. Any other exit,
# whatever failed, means the hook runs the check. No flag or environment
# variable grants a skip.
#
# Bash 3.2 compatible; BSD and GNU tools.

set -u

[ "$#" -eq 3 ] || exit 2
repository_root="$1"
check="$2"
package_path="$3"

# shellcheck source=main-root-lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/main-root-lib.sh" || exit 1

main_root=$(gaia_resolve_main_root "$repository_root") || exit 1
# git points GIT_INDEX_FILE at the index of the commit being made, which for
# `git commit <path>` is not the repository's own.
tree=$(git -C "$repository_root" write-tree 2>/dev/null) || exit 1
[ -n "$tree" ] || exit 1

line=$(printf '%s\t%s' "$check" "$package_path")
grep -Fxq -- "$line" "$main_root/.gaia/local/protected/audit/commit-checks-$tree" 2>/dev/null
