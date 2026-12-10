#!/usr/bin/env bash
# Single source of truth for the chore(deps) skip predicate: does the given
# subject (a PR title or a commit subject, depending on caller) begin with
# `chore(deps):` or `chore(deps-dev):`, AND is the changed-path list on stdin
# confined to a dependency manifest? A manifest is a path the case arm below
# lists literally (led by the root package.json, pnpm-lock.yaml and
# pnpm-workspace.yaml), or a path
# matching a registered package's `dependencyManifests` globs (registry and
# descriptor: `.claude/hooks/lib/gaia-packages.sh`), so `apps/web/package.json`
# is one and a nested manifest such as `apps/web/app/foo/package.json`, or one
# under an unregistered directory, is not.
#
# Usage: bash .gaia/scripts/chore-deps-skip.sh <subject> <<<"$paths"
# One path per line on stdin, blank lines ignored. This predicate drains all
# of stdin on every path, including a non-matching title, so a pipefail
# caller may pipe a live writer directly in with no SIGPIPE risk. Still build
# the list into a variable first, so the caller can tell a failed diff apart
# from an empty one. A here-string of that variable that cannot be written
# stops this script from running, so nothing prints `true`.
#
# A registry or descriptor that cannot be read prints `false` (not
# dependency-only) with the reason on stderr; it never prints `true`.
#
# Prints exactly `true` or `false` on stdout and always exits 0, including
# with no argument, an empty argument, a closed stdin, or no stdin at all, so
# a caller under `set -eu` can use this in a command substitution without
# aborting the step. Fails closed: an empty or unreadable path list is
# `false`, same as a non-matching title.
#
# Honest limit: a manifest is itself executable configuration (package.json
# `scripts`, pnpm-workspace.yaml `allowBuilds`/`overrides`), so a manifest-only
# diff under a dep-bump title still skips whatever this predicate gates.
#
# Consumers: `git grep chore-deps-skip`.
set -eu

# `--base <sha>` mode, tests.yml's: the changed paths are <sha>...HEAD in this
# script's tree instead of stdin (an unreadable diff is `false`), and a
# manifest change that moves the `msw` entry is `false`, because an msw bump
# regenerates the committed worker script that only the test suite checks.
base=""
if [ "${1-}" = --base ]; then
  base="${2-}"
  shift 2 || shift $#
fi
subject="${1-}"

# The registry lives beside this script's tree, so a caller running the script
# from a PR tree reads that tree's registry, whatever its own working directory.
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

paths=""
if [ -n "$base" ]; then
  paths="$(set -o pipefail; git -C "$repo_root" diff --name-only -z --no-renames "${base}...HEAD" 2>/dev/null | tr '\0' '\n')" \
    || { printf 'false\n'; exit 0; }
elif [ ! -t 0 ]; then
  # `changed_path=` first: a closed fd 0 (`<&-`) still passes `[ ! -t 0 ]`, and a `read`
  # on a closed fd assigns nothing, so `[ -n "$changed_path" ]` on an unset `changed_path` would trip
  # `set -u`. `read`'s own stderr is silenced for the same closed-fd case:
  # bash writes a "Bad file descriptor" diagnostic there that a caller under
  # `set -eu` never asked for and this predicate's contract never promises.
  changed_path=
  while IFS= read -r changed_path 2>/dev/null || [ -n "$changed_path" ]; do
    paths="${paths}${changed_path}"$'\n'
  done
fi

case "$subject" in
  'chore(deps):'* | 'chore(deps-dev):'*)
    manifest_only=1
    saw_path=0
    manifest_ere=''
    packages_lib="$repo_root/.claude/hooks/lib/gaia-packages.sh"
    load_status=0
    if [ -f "$packages_lib" ]; then
      # shellcheck source=/dev/null
      . "$packages_lib"
      gaia_packages_load "$repo_root" || load_status=$?
      if [ "$load_status" -eq 0 ]; then
        manifest_ere="$(gaia_package_globs_ere dependencyManifests)"
      else
        printf '%s\n' "$GAIA_PACKAGES_ERROR" >&2
      fi
    else
      load_status=1
      printf 'gaia-packages: .claude/hooks/lib/gaia-packages.sh is missing. Next step: restore it from git or run /update-gaia.\n' >&2
    fi
    changed_path=
    while IFS= read -r changed_path || [ -n "$changed_path" ]; do
      [ -n "$changed_path" ] || continue
      saw_path=1
      case "$changed_path" in
        # sanctioned copy of .gaia/scripts/react-doctor-version-lib.sh#dependency_manifest_files
        package.json | pnpm-lock.yaml | pnpm-workspace.yaml) ;;
      # gaia:maintainer-only:start
        # This maintainer checkout's CLI package manifest; its lockfile is the root one.
        .gaia/cli/package.json) ;;
      # gaia:maintainer-only:end
        *)
          if [ -z "$manifest_ere" ] || ! grep -Eq -- "$manifest_ere" < <(printf '%s\n' "$changed_path"); then
            manifest_only=0
          fi
          ;;
      esac
    done < <(printf '%s\n' "$paths")
    if [ "$load_status" -eq 0 ] && [ "$saw_path" -eq 1 ] && [ "$manifest_only" -eq 1 ]; then
      # With a base, only a miss (status 1) skips; an unreadable msw diff is
      # `false`. The match stays inside the shell: a redirection that feeds a
      # reader and fails returns 1, the same as a miss. `LC_ALL=C` because in a
      # UTF-8 locale an invalid byte can turn a match into a miss. `--no-color`,
      # `--no-ext-diff`, `--no-textconv` and `--text` keep git config and
      # attributes from replacing, coloring or omitting the text.
      msw_search_status=1
      if [ -n "$base" ]; then
        msw_search_status=2
        if msw_diff="$(git -C "$repo_root" diff --no-renames --no-color --no-ext-diff --no-textconv --text "${base}...HEAD" -- '*package.json' 2>/dev/null)"; then
          msw_search_status=0
          LC_ALL=C
          msw_entry_ere=$'(^|\n)[+-][[:space:]]*"msw":'
          [[ "$msw_diff" =~ $msw_entry_ere ]] || msw_search_status=$?
        fi
      fi
      if [ "$msw_search_status" -eq 1 ]; then
        printf 'true\n'
      else
        printf 'false\n'
      fi
    else
      printf 'false\n'
    fi
    ;;
  *) printf 'false\n' ;;
esac
