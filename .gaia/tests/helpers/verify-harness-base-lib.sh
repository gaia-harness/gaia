# shellcheck shell=bash
# File-wide: the runner's globals are assigned in the runner.
# shellcheck disable=SC2154
#
# Private to .gaia/tests/verify-harness.sh: the merge base with
# refs/remotes/origin/main and the temporary worktrees a run checks out, one
# per pushed commit and one per base commit a failing check re-runs on. Sourced
# by that runner after verify-harness-lib.sh, whose verify_git and
# verify_short_sha it calls. Defines functions only.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# verify_merge_base <commit>: print the merge base with origin/main, or fail.
verify_merge_base() {
  local remote_main
  remote_main="$(verify_git rev-parse -q --verify 'refs/remotes/origin/main^{commit}' 2>/dev/null)" || return 1
  [ -n "$remote_main" ] || return 1
  verify_git merge-base "$remote_main" "$1" 2>/dev/null
}

# verify_report_merge_base <commit> <prefix>: the staleness line, or the WARN
# naming the fetch; fails when there is no merge base.
verify_report_merge_base() {
  local commit="$1" prefix="$2" merge_base commit_date behind_count
  if ! verify_git rev-parse -q --verify 'refs/remotes/origin/main^{commit}' >/dev/null 2>&1; then
    printf 'WARN  %srefs/remotes/origin/main not found: run git fetch origin main; without a merge base, a failure not re-run on another commit counts as new\n' "$prefix"
    return 1
  fi
  if ! merge_base="$(verify_merge_base "$commit")" || [ -z "$merge_base" ]; then
    printf 'WARN  %sno merge base between refs/remotes/origin/main and %s: run git fetch origin main; without a merge base, a failure not re-run on another commit counts as new\n' \
      "$prefix" "$(verify_short_sha "$commit")"
    return 1
  fi
  commit_date="$(verify_git log -1 --format=%cs "$merge_base" 2>/dev/null)"
  behind_count="$(verify_git rev-list --count "$merge_base..refs/remotes/origin/main" 2>/dev/null)"
  printf 'BASE  %smerge base %s (%s), %s commit(s) behind refs/remotes/origin/main\n' \
    "$prefix" "$(verify_short_sha "$merge_base")" "${commit_date:-unknown date}" "${behind_count:-unknown}"
}

# verify_add_worktree <path> <commit>: a temporary detached worktree, recorded
# for the trap before anything can fail after its creation.
verify_add_worktree() {
  local worktree_path="$1" commit="$2"
  if ! verify_git worktree add --detach --quiet "$worktree_path" "$commit" >"$worktree_path.log" 2>&1; then
    return 1
  fi
  printf '%s\n' "$worktree_path" >>"$worktree_list_file"
}

# verify_link_dependencies <worktree>: symlink each node_modules directory of
# the verified checkout into the same place, so a re-run needs no install.
# git lists an ignored directory once without descending, so nested
# node_modules and other worktrees under .claude/worktrees are never walked.
verify_link_dependencies() {
  local worktree_path="$1" ignored_path relative_path
  while IFS= read -r -d '' ignored_path; do
    relative_path="${ignored_path%/}"
    case "/$relative_path" in
      */node_modules) ;;
      *) continue ;;
    esac
    [ -d "$verified_root/$relative_path" ] || continue
    [ -e "$worktree_path/$relative_path" ] && continue
    mkdir -p "$(dirname "$worktree_path/$relative_path")" || continue
    ln -s "$verified_root/$relative_path" "$worktree_path/$relative_path" || continue
    printf '%s\n' "$worktree_path/$relative_path" >>"$symlink_list_file"
  done < <(verify_git -c core.quotepath=false ls-files --others --ignored --exclude-standard --directory -z 2>/dev/null)
}

# verify_base_worktree <base-commit>: print the base worktree's path, creating
# it on first use; every failing check re-run on that commit shares it.
verify_base_worktree() {
  local merge_base="$1" worktree_path
  worktree_path="$(awk -v merge_base="$merge_base" '$1 == merge_base { print $2; exit }' "$base_worktree_map_file")"
  if [ -n "$worktree_path" ]; then
    printf '%s\n' "$worktree_path"
    return 0
  fi
  worktree_path="$run_temporary_directory/base-$(verify_short_sha "$merge_base")"
  verify_add_worktree "$worktree_path" "$merge_base" || return 1
  verify_link_dependencies "$worktree_path"
  printf '%s %s\n' "$merge_base" "$worktree_path" >>"$base_worktree_map_file"
  printf '%s\n' "$worktree_path"
}
