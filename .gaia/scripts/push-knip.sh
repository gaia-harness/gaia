#!/usr/bin/env bash
# push-knip.sh: run knip immediately before a push, for each knip target below
# that the pushed branch changes, so an unused export fails the push instead of
# a CI run.
# Never run by the pre-commit hook: work in progress has exports nothing imports
# yet. An audit fix is finished work, so --working-tree checks it before its commit.
# CI's knip step stays the fail-safe.
#
# Usage: bash .gaia/scripts/push-knip.sh <root> <sha>...
#        bash .gaia/scripts/push-knip.sh --working-tree <root>
#   <root> is the checkout being pushed from; each <sha> is a commit the push
#   puts on a remote branch (.githooks/pre-push passes them).
#   --working-tree asks before the commit exists: it checks <root>'s HEAD with
#   its uncommitted and untracked, non-ignored files, as a commit of them all
#   would be checked at its push. `gaia audit run` calls it after each fix. The
#   commit object it makes for that is on no branch, and <root>'s index is not
#   touched.
#
# A pushed commit's change is its diff against its merge base with the default
# branch, so a push that only adds a docs commit to a branch that changed app
# code still runs knip. With no
# merge base the change is unknown and every installed knip runs.
#
# Knip reads the working tree, not a commit. It runs for the pushed sha that is
# HEAD while no tracked file is modified; any other pushed sha whose change
# needs knip prints SKIP, as does a run with no pnpm on PATH, a package holding
# an untracked file (knip would read a file the push does not carry), a package
# whose untracked files git cannot list, or a package whose knip is not
# installed; CI's knip is then the check. Under --working-tree, modified and
# untracked files are part of what is checked, so neither causes a SKIP; a
# working tree git cannot snapshot does.
#
# A knip that reports findings is run again on HEAD's merge base, in a
# temporary detached worktree that links this checkout's node_modules
# directories and the ignored entries under each knip target. When every
# finding is also there, the branch did not cause it: the target prints
# PRE-EXISTING and passes, since Claude is blocked from `--no-verify` and
# nothing else gets the push through. Findings are compared by file, issue
# type and name, never by line, so a finding that only moved still matches.
# When the comparison cannot run (a knip too old for --output-file, no
# temporary directory, no jq, no readable findings report, no merge base, or
# the worktree or the base knip fails), every finding counts as new: the
# failure direction is a refused push.
#
# Exit: 0 knip passed, had nothing to check, or found only pre-existing
# findings; 1 knip reported a finding absent on the merge base or not compared
# with it, or exited without a findings report (its output is above); 2 usage
# error.

push_knip_usage() {
  printf 'usage: bash .gaia/scripts/push-knip.sh <root> <sha>... | --working-tree <root>\n' >&2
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
working_tree=0
if [ "$1" = --working-tree ]; then
  [ "$#" -eq 2 ] || push_knip_usage
  working_tree=1
  shift
fi
root="$1"
shift
[ -d "$root" ] || push_knip_usage

# Git exports these to a hook; every git call here names its tree with -C, and
# the merge-base worktree's own git and knip must not be pointed back at <root>.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR

script_directory="$(cd "$(dirname "$0")" && pwd -P)" || exit 2
# shellcheck source=/dev/null
. "$script_directory/branch-authorship-lib.sh" || exit 2

head_sha="$(git -C "$root" rev-parse -q --verify 'HEAD^{commit}' 2>/dev/null)" || head_sha=""
tree_clean=0
git -C "$root" diff --quiet HEAD -- 2>/dev/null && tree_clean=1

# push_knip_snapshot: print a commit of <root>'s working tree on top of HEAD,
# staged through a copy of the index. The identity is pinned because a machine
# with no git identity cannot make a commit object.
push_knip_snapshot() (
  index_directory="$(mktemp -d "${TMPDIR:-/tmp}/push-knip-index.XXXXXX")" || exit 1
  trap 'rm -rf "$index_directory"' EXIT
  index_file="$(git -C "$root" rev-parse --path-format=absolute --git-path index)" &&
    cp "$index_file" "$index_directory/index" || exit 1
  export GIT_INDEX_FILE="$index_directory/index"
  git -C "$root" add -A >/dev/null &&
    tree="$(git -C "$root" write-tree)" &&
    git -C "$root" -c user.name=push-knip -c user.email=push-knip@localhost \
      commit-tree "$tree" -p "$head_sha" -m 'working tree'
)

fix_findings="fix the findings above, commit, and push again"
fix_crash="fix that and push again"
stale_hint="; a finding this branch did not cause means a stale install or base (run pnpm install, then merge the default branch)"
if [ "$working_tree" -eq 1 ]; then
  # The merge-base worktree links into <root>, so its path must be absolute.
  root="$(cd "$root" && pwd -P)" || exit 2
  if ! head_sha="$(push_knip_snapshot 2>/dev/null)"; then
    printf 'SKIP  knip: git could not snapshot the working tree; the push and CI run knip\n'
    exit 0
  fi
  tree_clean=1
  set -- "$head_sha"
  fix_findings="fix the findings above"
  fix_crash="fix that"
  # The reader is a fixer, which may not merge.
  stale_hint=""
fi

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

scratch_directory=""
base_tree=""
base_tree_state=unmade
base_tree_failure=""
base_links=()

# Called from the EXIT trap.
# shellcheck disable=SC2329
push_knip_cleanup() {
  local link
  # The links go first, so removing the worktree never walks into the
  # node_modules they point at.
  for link in ${base_links[@]+"${base_links[@]}"}; do rm -f "$link"; done
  if [ -n "$base_tree" ] && [ "$base_tree_state" = made ]; then
    git -C "$root" worktree remove --force "$base_tree" >/dev/null 2>&1
  fi
  [ -n "$scratch_directory" ] && rm -rf "$scratch_directory"
}
trap push_knip_cleanup EXIT

# push_knip_fingerprints <knip json report>: one sorted line per finding,
# `<file>\t<issue type>\t<name>`; fails when the report does not parse. The
# name carries the finding's parent symbol and specifier where knip gives
# them, so `None` in two enums stays two findings. `owners`, which knip adds
# from a CODEOWNERS file, is not an issue type.
push_knip_fingerprints() {
  local fingerprints
  fingerprints="$(jq -r '.issues[] | .file as $file | to_entries[]
    | select((.value | type == "array") and .key != "owners") | .key as $type | .value[]
    | [$file, $type, (if type == "array" then (map(if type == "object" then (.name // "") else tostring end) | join(","))
        elif type == "object" then ([.namespace, .name, .specifier] | map(select(type == "string" and . != "")) | join(" "))
        else tostring end)] | @tsv' "$1" 2>/dev/null)" || return 1
  [ -z "$fingerprints" ] || printf '%s\n' "$fingerprints" | LC_ALL=C sort -u
}

# push_knip_link_wanted <ignored path>: a node_modules directory, or an entry
# under a knip target's directory.
push_knip_link_wanted() {
  local directory
  case "/$1" in
    */node_modules) return 0 ;;
  esac
  for directory in "${knip_directories[@]}"; do
    case "$1" in
      "$directory"/*) return 0 ;;
    esac
  done
  return 1
}

# push_knip_base_tree: make the merge-base worktree once, with every
# node_modules directory of <root> linked into the same place, so knip runs
# there without an install, and every ignored entry under a knip target linked
# too: knip loads the package's config files, which read its ignored files (an
# env file, a linked worktree's port file, generated route types). On failure
# it sets base_tree_failure, and every later call fails too.
push_knip_base_tree() {
  local base_commit ignored_path relative_path
  case "$base_tree_state" in
    made) return 0 ;;
    failed) return 1 ;;
  esac
  base_tree_state=failed
  base_tree_failure="the merge-base worktree could not be created"
  if ! base_commit="$(gaia_authorship_merge_base "$root" "$head_sha")"; then
    base_tree_failure="HEAD has no merge base with the default branch"
    return 1
  fi
  base_tree="$scratch_directory/base"
  git -C "$root" worktree add --detach --quiet "$base_tree" "$base_commit" >/dev/null 2>&1 || return 1
  base_tree_state=made
  base_short_sha="${base_commit:0:9}"
  # git lists an ignored directory once without descending, so nested
  # node_modules and other worktrees are never walked.
  while IFS= read -r -d '' ignored_path; do
    relative_path="${ignored_path%/}"
    push_knip_link_wanted "$relative_path" || continue
    [ -e "$root/$relative_path" ] && [ ! -e "$base_tree/$relative_path" ] || continue
    mkdir -p "$(dirname "$base_tree/$relative_path")" || continue
    ln -s "$root/$relative_path" "$base_tree/$relative_path" || continue
    base_links+=("$base_tree/$relative_path")
  done < <(git -C "$root" -c core.quotepath=false ls-files --others --ignored --exclude-standard --directory -z 2>/dev/null)
  return 0
}

# push_knip_new_findings <index> <head report> <output file>: write the
# findings absent on the merge base to <output file>, one per line; fails, with
# comparison_failure set, when the comparison cannot run. Never call it in a
# command substitution: the worktree it makes must reach the EXIT trap.
push_knip_new_findings() {
  local index="$1" head_report="$2" output_file="$3" base_report base_output base_status head_fingerprints base_fingerprints
  if ! command -v jq >/dev/null 2>&1; then
    comparison_failure="jq is not on PATH"
    return 1
  fi
  if ! head_fingerprints="$(push_knip_fingerprints "$head_report")" || [ -z "$head_fingerprints" ]; then
    comparison_failure="knip wrote no readable findings report"
    return 1
  fi
  push_knip_base_tree || {
    comparison_failure="$base_tree_failure"
    return 1
  }
  base_report="$scratch_directory/base-$index.report"
  # pnpm installs before a script when it judges node_modules stale; here that
  # install would write through the links into <root>'s node_modules.
  base_output="$scratch_directory/base-$index.out"
  pnpm --config.verify-deps-before-run=false -C "$base_tree/${knip_directories[index]}" knip --reporter json --output-file "json=$base_report" >"$base_output" 2>&1
  base_status=$?
  if [ "$base_status" -gt 1 ] || ! base_fingerprints="$(push_knip_fingerprints "$base_report")"; then
    printf '  knip on merge base %s exited %s; the end of its output:\n' "$base_short_sha" "$base_status"
    tail -n 20 "$base_output" | sed 's/^/    /'
    comparison_failure="knip could not run on merge base $base_short_sha"
    return 1
  fi
  LC_ALL=C comm -23 <(printf '%s\n' "$head_fingerprints") <(printf '%s\n' "$base_fingerprints") >"$output_file"
}

# push_knip_plain <label> <directory> <why>: run knip with no merge-base
# comparison, so every finding counts; sets failed on a finding or a crash.
push_knip_plain() {
  local label="$1" directory="$2" why="$3" plain_status
  pnpm -C "$directory" knip
  plain_status=$?
  if [ "$plain_status" -eq 0 ]; then
    printf 'PASS  knip %s\n' "$label"
  elif [ "$plain_status" -eq 1 ]; then
    printf 'FAIL  knip %s: %s (not compared with the merge base: %s)\n' "$label" "$fix_findings" "$why"
    failed=1
  else
    printf 'FAIL  knip %s: knip exited %s, so it crashed or its configuration is wrong (its output is above); %s\n' \
      "$label" "$plain_status" "$fix_crash"
    failed=1
  fi
}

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
  # A snapshot holds the untracked files too.
  if [ "$working_tree" -eq 1 ]; then
    untracked=""
  elif ! untracked="$(git -C "$root" ls-files --others --exclude-standard -z -- "${knip_directories[index]}" 2>/dev/null | tr '\0' '\n'; exit "${PIPESTATUS[0]}")"; then
    printf 'SKIP  knip %s: git could not list the untracked files under it; CI runs knip\n' "$label"
    continue
  fi
  if [ -n "$untracked" ]; then
    printf 'SKIP  knip %s: an untracked file under it is not in the push, and knip would read it; CI runs knip\n' "$label"
    continue
  fi
  if [ -z "$scratch_directory" ]; then
    scratch_directory="$(mktemp -d "${TMPDIR:-/tmp}/push-knip.XXXXXX")" || {
      printf '  no temporary directory could be made, so knip runs without the merge-base comparison\n'
      push_knip_plain "$label" "$directory" "make a temporary directory to compare"
      continue
    }
  fi
  head_report="$scratch_directory/head-$index.report"
  head_output="$scratch_directory/head-$index.out"
  pnpm -C "$directory" knip --reporter symbols --reporter json --output-file "json=$head_report" 2>&1 | tee "$head_output"
  knip_status="${PIPESTATUS[0]}"
  # A knip older than --output-file rejects the flag and runs nothing; run it
  # plain, with no merge-base comparison, so every finding counts.
  if [ "$knip_status" -eq 1 ] && grep -qF -- "Unknown option '--output-file'" "$head_output"; then
    printf '  this knip does not know --output-file, so it runs without the merge-base comparison\n'
    push_knip_plain "$label" "$directory" "upgrade knip to compare"
    continue
  fi
  if [ "$knip_status" -eq 0 ]; then
    printf 'PASS  knip %s\n' "$label"
    continue
  fi
  # Exit 1 is also what a rejected argument or a failed pnpm returns, with no
  # report written; only a written report makes it a findings result, and with
  # jq on PATH only one that parses.
  if [ "$knip_status" -ne 1 ] || [ ! -s "$head_report" ] || { command -v jq >/dev/null 2>&1 && ! jq -e . "$head_report" >/dev/null 2>&1; }; then
    printf 'FAIL  knip %s: knip exited %s without a findings report, so it crashed or its configuration is wrong (its output is above); %s\n' \
      "$label" "$knip_status" "$fix_crash"
    failed=1
    continue
  fi
  comparison_failure=""
  new_findings_file="$scratch_directory/new-$index.txt"
  if push_knip_new_findings "$index" "$head_report" "$new_findings_file"; then
    if [ ! -s "$new_findings_file" ]; then
      printf 'PRE-EXISTING  knip %s: every finding above is also on merge base %s, so this branch did not cause it\n' \
        "$label" "$base_short_sha"
      continue
    fi
    printf '  absent on merge base %s:\n' "$base_short_sha"
    sed 's/^/    /' "$new_findings_file"
  else
    printf '  not compared with the merge base (%s), so every finding counts\n' "$comparison_failure"
  fi
  printf 'FAIL  knip %s: %s%s\n' "$label" "$fix_findings" "$stale_hint"
  failed=1
done
exit "$failed"
