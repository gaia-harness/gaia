#!/usr/bin/env bash
# Lints the frontend files a branch changed, rather than the whole app, which
# is slow at scale. The tests workflow's `Vitest and Playwright` check runs it
# since its last green base. The Quality Gate and the audit run it with
# --working-tree.
#
# What it does not catch: a type-aware rule judges a file by the types it
# imports, so a changed type can put an error in an untouched importer. That
# file is not in the delta, and only a whole-app lint reports it.
#
# Usage: frontend-lint-delta.sh --root <dir> (--base <ref> | --working-tree) [--plan]
#        [--skip-member <dir>]
#
# --base is the last-green base the job resolved (.github/audit/resolve-check-base.sh).
# --working-tree takes the changes since the merge base with --base, or with the
# default branch without it, uncommitted and untracked files included. It fixes
# what it can, runs the `lint` script of each other workspace member with a
# changed file, and lints everything when no base resolves. It keeps its verdicts
# in the cache `pnpm lint` uses, where the commit hook's lint-staged finds them.
# --skip-member leaves that member's `lint` script out, under --working-tree.
# --plan prints the decision instead of linting: `full`, `none`, or `delta`
# followed by one changed path per line, relative to apps/web/, then one
# `member <dir>` line per other folder with a package.json above a changed path.
#
# A change to a lint input (the ESLint or Prettier config of the web app or at
# the top of the repository, the test globs the ESLint config imports, the CSS
# under app/styles that the Tailwind rules read, .editorconfig,
# apps/web/.prettierignore, apps/web/.gitignore (ESLint ignores what it lists),
# a tsconfig the type-aware rules read, or a manifest or lockfile that can move
# a lint plugin) can turn an untouched file red, so it lints everything instead.
# So does a change to the lint cache wrapper: without --working-tree, only the
# full lint runs through it.
# --no-renames lists a moved file's new path, and its importers must change
# their import path, so an architecture-boundaries violation from a move is in
# the delta too. --diff-filter=d drops deleted paths, which ESLint cannot open;
# the lint input match reads them, because deleting an input can turn a file red.
# --no-warn-ignored keeps an explicitly passed ignored file (the msw worker
# script) from tripping --max-warnings=0.
#
# Exit: 0 when the lint passes or nothing is lintable, 1 on a lint failure, 2
# on a usage error or a diff that cannot be read (never read as "no change").
# A full lint exits with pnpm's own status.

set -euo pipefail

root=""
base=""
plan=false
working_tree=false
skip_member=""
delta_file=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --root | --base | --skip-member)
      [ "$#" -ge 2 ] || { echo "frontend-lint-delta: $1 needs a value" >&2; exit 2; }
      case "$1" in
        --root) root="$2" ;;
        --base) base="$2" ;;
        --skip-member) skip_member="$2" ;;
      esac
      shift 2
      ;;
    --plan)
      plan=true
      shift
      ;;
    --working-tree)
      working_tree=true
      shift
      ;;
    *)
      echo "frontend-lint-delta: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ -z "$root" ] || [ ! -d "$root" ]; then
  echo "frontend-lint-delta: --root must name an existing directory" >&2
  exit 2
fi
# A lint runs the package scripts and ESLint config under --root, and a
# working-tree diff runs the programs that repository's git config names, so
# only a plan of a committed range may read another checkout.
if [ "$plan" = false ] || [ "$working_tree" = true ]; then
  script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
  if [ "$(cd "$root" && pwd -P)" != "$script_root" ]; then
    echo "frontend-lint-delta: --root must be the checkout holding this script, ${script_root}" >&2
    exit 2
  fi
fi

if [ "$working_tree" = false ] && [ -z "$base" ]; then
  echo "frontend-lint-delta: --base or --working-tree is required" >&2
  exit 2
fi
if [ "$working_tree" = false ] && [ -n "$skip_member" ]; then
  echo "frontend-lint-delta: --skip-member needs --working-tree" >&2
  exit 2
fi

# lint_everything <why>
lint_everything() {
  if [ "$plan" = true ]; then
    echo full
    exit 0
  fi
  echo "frontend-lint-delta: $1, linting every frontend file"
  # exec replaces the shell, so the EXIT trap never removes this file.
  [ -z "$delta_file" ] || rm -f "$delta_file"
  if [ -n "$skip_member" ]; then
    exec pnpm -C "$root" -r --filter "!./$skip_member" --if-present --no-bail run lint
  fi
  if [ "$working_tree" = true ]; then
    exec pnpm -C "$root" lint
  fi
  exec pnpm -C "$root/apps/web" lint-dry
}

if [ "$working_tree" = true ] && [ -z "$base" ]; then
  # shellcheck source=/dev/null
  . "$(dirname "${BASH_SOURCE[0]}")/../../.claude/hooks/lib/audit-base-provenance.sh"
  IFS=$'\t' read -r _ _ base <<<"$(audit_resolve_base_provenance "$root" default-branch)" || true
  [ -n "$base" ] || lint_everything "no base to compare with"
fi

# Only a commit id reaches the git commands below: a value that starts with a
# dash would be read as an option, such as one that writes a file.
if ! base_commit="$(git -C "$root" rev-parse --verify --quiet --end-of-options "${base}^{commit}")"; then
  echo "frontend-lint-delta: could not read the diff from ${base}" >&2
  exit 2
fi

delta_file="$(mktemp)"
trap 'rm -f "$delta_file"' EXIT

diff_target="${base_commit}...HEAD"
if [ "$working_tree" = true ] && ! diff_target="$(git -C "$root" merge-base "$base_commit" HEAD)"; then
  echo "frontend-lint-delta: could not read the diff from ${base}" >&2
  exit 2
fi

# changed_paths <diff option>...: the NUL-delimited paths the change touches.
changed_paths() {
  git -C "$root" diff --name-only -z --no-renames "$@" "$diff_target" -- || return 1
  if [ "$working_tree" = true ]; then
    git -C "$root" ls-files -z --others --exclude-standard
  fi
}

if ! changed_paths --diff-filter=d > "$delta_file" \
  || ! changed_lines="$(changed_paths | tr '\0' '\n')"; then
  echo "frontend-lint-delta: could not read the diff from ${base}" >&2
  exit 2
fi

lint_input_pattern='^(apps/web/)?(eslint|prettier)\.config\.|^apps/web/app/styles/.*\.css$|^\.editorconfig$|^apps/web/\.(prettierignore|gitignore)$|^apps/web/node-test-globs\.mjs$|^(apps/web/)?tsconfig[^/]*\.json$|^apps/web/package\.json$|^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$|^\.gaia/scripts/eslint-keyed-cache.mjs$'
# A here-string, not a pipe into `grep -q`: under pipefail an early-exiting
# reader can SIGPIPE the writer and turn a match into a false miss.
if grep -qE "$lint_input_pattern" <<<"$changed_lines"; then
  lint_everything "a lint input changed"
fi

lint_paths=()
while IFS= read -r -d '' path; do
  case "$path" in
    apps/web/*.js | apps/web/*.jsx | apps/web/*.ts | apps/web/*.tsx | apps/web/*.mjs | apps/web/*.cjs)
      lint_paths+=("${path#apps/web/}") ;;
  esac
done < "$delta_file"

# Each folder above a changed path that holds a package.json. pnpm matches no
# project for one outside the workspace. A deletion counts: it can break an
# importer in its member.
members=""
if [ "$working_tree" = true ]; then
  while IFS= read -r path; do
    case "$path" in apps/web/*) continue ;; esac
    while [[ "$path" == */* ]]; do
      path="${path%/*}"
      [ "$path" != "$skip_member" ] || continue
      [ -f "$root/$path/package.json" ] || continue
      case $'\n'"$members" in *$'\n'"$path"$'\n'*) continue ;; esac
      members+="$path"$'\n'
    done
  done <<<"$changed_lines"
fi

if [ "${#lint_paths[@]}" -eq 0 ] && [ -z "$members" ]; then
  if [ "$plan" = true ]; then
    echo none
  else
    echo "frontend-lint-delta: no lintable frontend file changed since ${base}"
  fi
  exit 0
fi

if [ "$plan" = true ]; then
  echo delta
  [ "${#lint_paths[@]}" -eq 0 ] || printf '%s\n' ${lint_paths[@]+"${lint_paths[@]}"}
  while IFS= read -r path; do
    [ -z "$path" ] || echo "member $path"
  done <<<"$members"
  exit 0
fi

status=0
if [ -n "$members" ]; then
  member_filters=()
  while IFS= read -r path; do
    [ -z "$path" ] || member_filters+=(--filter "./$path")
  done <<<"$members"
  pnpm -C "$root" ${member_filters[@]+"${member_filters[@]}"} --if-present --no-bail run lint || status=1
fi
if [ "${#lint_paths[@]}" -gt 0 ]; then
  eslint_command=(eslint --fix-dry-run)
  [ "$working_tree" = false ] \
    || eslint_command=(node ../../.gaia/scripts/eslint-keyed-cache.mjs ./node_modules/.cache/eslint --fix)
  echo "frontend-lint-delta: linting ${#lint_paths[@]} changed file(s)"
  pnpm -C "$root/apps/web" exec ${eslint_command[@]+"${eslint_command[@]}"} --max-warnings=0 --no-warn-ignored -- ${lint_paths[@]+"${lint_paths[@]}"} || status=1
fi
exit "$status"
