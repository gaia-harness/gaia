#!/usr/bin/env bash
# shellcheck shell=bash
#
# protected-closure.sh <repo root>: walk every tracked script in the autonomy
# protected set, follow each file it sources or executes, transitively, and
# print `missing <path>` for every file reached that the set does not hold,
# then `entries <n>` and `closure <n>`. A protected file that runs an
# unprotected one lets a run change the guard's behaviour without touching the
# guard, so the set must hold the whole closure.
#
# A reference counts when a non-comment line names a tracked file ending in
# .sh, .mjs, .js or .cjs (or the CLI bundle, .gaia/cli/gaia and
# gaia-maintainer) after `.`, `source`, `bash`, `sh`, `node` or `exec`, or as
# the first word of a command, quoted or not, behind a directory variable.
# The directory part is resolved against the script's own folder and the repo
# root, whichever names a tracked file. A form this scan does not read shows up
# as a gap a human closes; it is never a runtime decision.
#
# Scoped out: statusline scripts (they display, they refuse nothing) and
# .gaia/cli/src (the bundle is what runs). Maintainer-only: .gaia/tests is
# release-excluded wholesale.

# The grep patterns hold a literal $ on purpose.
# shellcheck disable=SC2016

set -uo pipefail

root=$(cd "$1" && pwd -P) || exit 2
# shellcheck source=/dev/null
. "$root/.gaia/scripts/autonomy-lib.sh" || exit 2
globs=$(autonomy_protected_globs "$root") || exit 2
[ -n "$globs" ] || exit 2

tracked=$(git -C "$root" ls-files -z | tr '\0' '\n') || exit 2

is_tracked() { grep -qxF -- "$1" <<<"$tracked"; }

# normalize <path>: collapse `.` and `..` segments.
normalize() {
  local path="$1" part out=()
  local IFS=/
  for part in $path; do
    case "$part" in
      '' | .) ;;
      ..) [ "${#out[@]}" -gt 0 ] && unset 'out[${#out[@]}-1]' ;;
      *) out+=("$part") ;;
    esac
  done
  printf '%s' "${out[*]-}"
}

# resolve <file> <token>: print the tracked path the token names, if any.
resolve() {
  local directory="${1%/*}" token="$2" tail candidate
  [ "$directory" != "$1" ] || directory=.
  token=${token//\"/}
  token=${token//\'/}
  tail=${token##*\}}
  case "$tail" in
    "$token") tail=$(sed -E 's#^\$[A-Za-z_][A-Za-z0-9_]*##' <<<"$token") ;;
  esac
  tail=${tail#/}
  for candidate in "$directory/$tail" "$tail"; do
    candidate=$(normalize "$candidate")
    if is_tracked "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
}

# references <file>: the tokens on its source and execute lines.
references() {
  grep -v -E '^[[:space:]]*#' "$root/$1" 2>/dev/null |
    grep -o -E '(^|[;&|(`[:space:]]|\$\()(\.|source|bash|sh|node|exec)?[[:space:]]*"?[$A-Za-z0-9_{}./-]*(\.(sh|mjs|js|cjs)|\.gaia/cli/gaia(-maintainer)?)"?([[:space:]]|$|[;)|&])' |
    grep -o -E '"?[$A-Za-z0-9_{}./-]*(\.(sh|mjs|js|cjs)|\.gaia/cli/gaia(-maintainer)?)"?' | sort -u
}

script_like() {
  case "$1" in
    *.sh | *.mjs | *.js | *.cjs | .githooks/*) return 0 ;;
  esac
  local first=''
  IFS= read -r first <"$root/$1" 2>/dev/null
  case "$first" in '#!'*) return 0 ;; esac
  return 1
}

queue=()
entries=0
while IFS= read -r file; do
  autonomy_protected_match "$file" "$globs" || continue
  script_like "$file" || continue
  queue+=("$file")
  entries=$((entries + 1))
done <<<"$tracked"

seen=$'\n'
index=0
while [ "$index" -lt "${#queue[@]}" ]; do
  file=${queue[$index]}
  index=$((index + 1))
  case "$seen" in *$'\n'"$file"$'\n'*) continue ;; esac
  seen="$seen$file"$'\n'
  case "$file" in .gaia/cli/src/* | .gaia/statusline/*) continue ;; esac
  autonomy_protected_match "$file" "$globs" || printf 'missing %s\n' "$file"
  while IFS= read -r token; do
    [ -n "$token" ] || continue
    target=$(resolve "$file" "$token")
    [ -n "$target" ] && [ "$target" != "$file" ] && queue+=("$target")
  done < <(references "$file")
done

printf 'entries %s\n' "$entries"
printf 'closure %s\n' "$(($(printf '%s' "$seen" | grep -c .)))"
