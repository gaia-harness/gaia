#!/usr/bin/env bash
# shellcheck shell=bash
#
# protected-closure.sh <repo root>: walk every tracked script in the autonomy
# protected set, and every `command` string in a protected Claude settings file,
# follow each file they source or execute, transitively, and
# print `missing <path>` for every file reached that the set does not hold,
# then `entries <n>` and `closure <n>`. A protected file that runs an
# unprotected one lets a run change the guard's behaviour without touching the
# guard, so the set must hold the whole closure.
#
# A reference counts when a non-comment line names a tracked file ending in
# .sh, .mjs, .js or .cjs (or the CLI bundle, .gaia/cli/gaia and
# gaia-maintainer) after `.`, `source`, `bash`, `sh`, `node` or `exec`, or as
# the first word of a command, quoted or not, behind a directory variable, or
# when a line assigns a path ending in .sh, .mjs, .js or .cjs (not the CLI
# bundle) to a variable the file names, quoted, after one of those words,
# alone or behind a directory variable.
# The directory part is resolved against the script's own folder and the repo
# root, whichever names a tracked file. Behind a directory variable it falls
# back to every tracked file outside a test, tests, __tests__ or fixtures folder
# whose path ends in it; a file name built from a variable stands for every
# tracked file it can spell, in any folder. One that still resolves to nothing,
# with a folder or a hyphenated file name, is printed as
# `unresolved <file> <token>`. `.gaia/scripts/$slug.sh` stands for the guards
# the file names on its `run_guard <slug>` lines, never for every script.
#
# A variable is followed only within the file that assigns it: a path one file
# assigns and another runs is not reported, so protect it by hand.
#
# Scoped out: .gaia/cli/src (the bundle is what runs), and `x.sh`, the
# placeholder a lint message prints.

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

# resolve <file> <token>: print each tracked path the token names, one per line.
resolve() {
  local directory="${1%/*}" token="$2" tail candidate
  [ "$directory" != "$1" ] || directory=.
  token=${token//\"/}
  token=${token//\'/}
  tail=${token##*\}}
  case "$tail" in
    "$token") tail=$(sed -E 's#^\$([A-Za-z_][A-Za-z0-9_]*|[0-9])##' <<<"$token") ;;
  esac
  tail=${tail#/}
  case "$tail" in
    .gaia/scripts/'$slug.sh')
      sed -n -E 's#^[^\#]*run_guard ([a-z0-9-]+).*#.gaia/scripts/\1.sh#p' "$root/$1" | sort -u
      return 0
      ;;
  esac
  for candidate in "$directory/$tail" "$tail"; do
    candidate=$(normalize "$candidate")
    if is_tracked "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  # Only a directory variable hides the folder; a bare name is left alone.
  case "$2" in *'$'*) ;; *) return 0 ;; esac
  candidate=$(normalize "$tail")
  # A name built from a variable stands for every tracked file it can spell.
  case "$candidate" in
    *'$'*)
      candidate=$(sed -E 's#[.]#[.]#g; s#\$\{?[A-Za-z_][A-Za-z0-9_]*\}?#[^/]*#g' <<<"$candidate")
      grep -E "(^|/)$candidate\$" <<<"$tracked"
      return 0
      ;;
  esac
  awk -v suffix="/$candidate" 'length($0) >= length(suffix) && substr($0, length($0) - length(suffix) + 1) == suffix && $0 !~ /(^|\/)(tests?|__tests__|fixtures)\//' <<<"$tracked"
}

# references <file>: the tokens on its source and execute lines, and the paths
# assigned to a variable the file names, quoted, after a source or execute word.
references() {
  local variable
  while IFS= read -r variable; do
    [ -n "$variable" ] || continue
    grep -E "(^|[[:space:]])$variable=" "$root/$1" |
      grep -o -E '"?[$A-Za-z0-9_{}./-]*\.(sh|mjs|js|cjs)"?'
  done < <(grep -v -E '^[[:space:]]*#' "$root/$1" 2>/dev/null |
    grep -o -E '(^|[;&|(`[:space:]])(\.|source|bash|sh|node|exec)[[:space:]]+"(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/)?\$\{?[A-Za-z_][A-Za-z0-9_]*\}?"' |
    sed -E 's/.*\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?"/\1/' | sort -u)
  grep -v -E '^[[:space:]]*#' "$root/$1" 2>/dev/null |
    grep -o -E "(^|[;&|(\`[:space:]]|\\\$\\()(\\.|source|bash|sh|node|exec)?[[:space:]]*[\"']?[\$A-Za-z0-9_{}./-]*(\\.(sh|mjs|js|cjs)|\\.gaia/cli/gaia(-maintainer)?)[\"']?([[:space:]]|\$|[;)|&,])" |
    grep -o -E "[\"']?[\$A-Za-z0-9_{}./-]*(\\.(sh|mjs|js|cjs)|\\.gaia/cli/gaia(-maintainer)?)[\"']?" | sort -u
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
# A settings file is no script, but every `command` string in it runs.
while IFS= read -r file; do
  case "$file" in *.claude/settings*.json) ;; *) continue ;; esac
  autonomy_protected_match "$file" "$globs" || continue
  commands=$(jq -r '.. | objects | .command? // empty | strings' "$root/$file") || exit 2
  while IFS= read -r token; do
    [ -n "$token" ] || continue
    targets=$(resolve "$file" "${token#/}")
    while IFS= read -r target; do
      [ -z "$target" ] || queue+=("$target")
    done <<<"$targets"
  done < <(grep -o -E '[$A-Za-z0-9_{}./-]*(\.(sh|mjs|js|cjs)|\.gaia/cli/gaia(-maintainer)?)($|[^A-Za-z0-9_-])' <<<"$commands" |
    sed -E 's#[^A-Za-z0-9_-]$##' | sort -u)
done <<<"$tracked"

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
  case "$file" in .gaia/cli/src/*) continue ;; esac
  autonomy_protected_match "$file" "$globs" || printf 'missing %s\n' "$file"
  while IFS= read -r token; do
    [ -n "$token" ] || continue
    targets=$(resolve "$file" "$token")
    if [ -z "$targets" ]; then
      case "$token" in
        */x.sh\" | */x.sh) ;;
        *'$'*/*.* | *'$'*[a-z]-*.*) printf 'unresolved %s %s\n' "$file" "$token" ;;
      esac
      continue
    fi
    while IFS= read -r target; do
      [ "$target" = "$file" ] || queue+=("$target")
    done <<<"$targets"
  done < <(references "$file")
done

printf 'entries %s\n' "$entries"
printf 'closure %s\n' "$(($(printf '%s' "$seen" | grep -c .)))"
