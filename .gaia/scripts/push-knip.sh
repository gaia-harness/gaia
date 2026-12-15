#!/usr/bin/env bash
# push-knip.sh: run knip immediately before a push, for each knip target below
# that the pushed branch changes, so an unused export fails the push instead of
# a CI run.
# Never run at commit time: work in progress has exports nothing imports yet.
# CI's knip step stays the fail-safe.
#
# Usage: bash .gaia/scripts/push-knip.sh <root> <sha>...
#   <root> is the checkout being pushed from; each <sha> is a commit the push
#   puts on a remote branch (.githooks/pre-push passes them).
#
# A pushed commit's change is its diff against its merge base with the default
# branch, so a push that only adds a docs commit to a branch that changed app
# code still runs knip. With no
# merge base the change is unknown and every installed knip runs.
#
# Knip reads the working tree, not a commit. It runs for the pushed sha that is
# HEAD while no tracked file is modified; any other pushed sha whose change
# needs knip prints SKIP, as does a run with no pnpm on PATH, a package holding
# an untracked file (knip would read a file the push does not carry), or a
# package whose knip is not installed; CI's knip is then the check.
#
# Exit: 0 knip passed or had nothing to check; 1 knip reported a finding (its
# output is above); 2 usage error.

push_knip_usage() {
  printf 'usage: bash .gaia/scripts/push-knip.sh <root> <sha>...\n' >&2
  exit 2
}

# path_changed_under <directory> <newline-separated paths>
path_changed_under() {
  case $'\n'"$2" in
    *$'\n'"$1"/*) return 0 ;;
  esac
  return 1
}

[ "$#" -ge 2 ] || push_knip_usage
root="$1"
shift
[ -d "$root" ] || push_knip_usage

script_directory="$(cd "$(dirname "$0")" && pwd -P)" || exit 2
# shellcheck source=/dev/null
. "$script_directory/branch-authorship-lib.sh" || exit 2

head_sha="$(git -C "$root" rev-parse -q --verify 'HEAD^{commit}' 2>/dev/null)" || head_sha=""
tree_clean=0
git -C "$root" diff --quiet HEAD -- 2>/dev/null && tree_clean=1

# Each knip target: the label printed, and the directory knip runs in, relative
# to <root>. A target runs when a changed path sits under its directory.
knip_labels=("apps/web")
knip_directories=("apps/web")
# gaia:maintainer-only:start
knip_labels+=(".gaia/cli")
knip_directories+=(".gaia/cli")
# gaia:maintainer-only:end

needed=()
for index in "${!knip_directories[@]}"; do needed[index]=0; done

for pushed_sha in "$@"; do
  [[ "$pushed_sha" =~ ^[0-9a-f]{40}$ || "$pushed_sha" =~ ^[0-9a-f]{64}$ ]] || push_knip_usage
  changed_paths=""
  change_known=0
  if merge_base="$(gaia_authorship_merge_base "$root" "$pushed_sha")"; then
    changed_paths="$(git -C "$root" diff --name-only -z --no-renames "$merge_base" "$pushed_sha" -- 2>/dev/null | tr '\0' '\n'; exit "${PIPESTATUS[0]}")" && change_known=1
  fi
  for index in "${!knip_directories[@]}"; do
    directory="${knip_directories[index]}"
    if [ "$change_known" -eq 1 ]; then
      path_changed_under "$directory" "$changed_paths" || continue
    fi
    if [ "$pushed_sha" = "$head_sha" ] && [ "$tree_clean" -eq 1 ]; then
      needed[index]=1
    else
      printf 'SKIP  knip %s @%s: knip reads the working tree, and that commit is not a clean HEAD; CI runs knip\n' \
        "${knip_labels[index]}" "${pushed_sha:0:9}"
    fi
  done
done

failed=0
for index in "${!knip_directories[@]}"; do
  [ "${needed[index]}" -eq 1 ] || continue
  label="${knip_labels[index]}"
  directory="$root/${knip_directories[index]}"
  if ! command -v pnpm >/dev/null 2>&1; then
    printf 'SKIP  knip %s: pnpm is not on PATH; CI runs knip\n' "$label"
    continue
  fi
  if [ ! -x "$directory/node_modules/.bin/knip" ]; then
    printf 'SKIP  knip %s: knip is not installed (run pnpm install); CI runs knip\n' "$label"
    continue
  fi
  untracked="$(git -C "$root" ls-files --others --exclude-standard -z -- "${knip_directories[index]}" 2>/dev/null | tr '\0' '\n')"
  if [ -n "$untracked" ]; then
    printf 'SKIP  knip %s: an untracked file under it is not in the push, and knip would read it; CI runs knip\n' "$label"
    continue
  fi
  if pnpm -C "$directory" knip; then
    printf 'PASS  knip %s\n' "$label"
  else
    printf 'FAIL  knip %s: fix the findings above, commit, and push again; a finding this branch did not cause means a stale install or base (run pnpm install, then merge the default branch)\n' "$label"
    failed=1
  fi
done
exit "$failed"
