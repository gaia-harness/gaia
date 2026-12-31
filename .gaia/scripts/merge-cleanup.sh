#!/usr/bin/env bash
# shellcheck shell=bash
#
# merge-cleanup.sh: the local cleanup after a pull request merged. It removes
# the branch's worktree when it has one, deletes the branch, prunes its local
# state, and brings the main checkout's default branch up to date.
#
#   bash .gaia/scripts/merge-cleanup.sh --pr <N>
#   bash .gaia/scripts/merge-cleanup.sh --pr <N> --check <worktree path>
#
# `--check` runs the checks for that one worktree and removes nothing. It is
# for a caller about to remove the tree another way, as `ExitWorktree` does.
#
# Every check runs before the first change, so a stop at a check leaves the
# worktree, the branch and the main checkout as they were:
#   - the pull request reads MERGED on GitHub (a queued merge does not)
#   - the branch is not the default branch (a fork's pull request can come
#     from a branch of that name)
#   - the branch holds no commit the merged pull request lacks
#   - for a fork's pull request, the branch is at the merged head exactly
#   - its worktree passes worktree-removal-check.sh
#   - this command does not run from inside that worktree (`--check` may)
#   - a main checkout sitting on the branch has no uncommitted tracked change,
#     and no linked worktree holds the default branch it has to move to
# git itself refuses to remove a locked worktree, which is how a running
# session marks the tree it is in; nothing is deleted then either.
#
# A main checkout on any other branch may belong to another session, so the pull
# is skipped and said so. Nothing here forces a pull or stashes.
#
# Safe to run again after a stop or a partial run: a step already done is
# skipped.
#
# Exit codes:
#   0   done, and the last line says whether the main checkout was pulled. With
#       --check, nothing blocks the removal.
#   1   stopped, with the reason and a `Next step:` line. A failed pull or
#       install comes after the removal, and the message says so.
#   2   a usage error, or the pull request, the repository or the worktree
#       cannot be read
#
# Bash 3.2 compatible. Never `cd` outside a subshell.

set -uo pipefail

PROGRAM_NAME="merge-cleanup.sh"
SCRIPT_DIRECTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)" || exit 2

# shellcheck source=main-root-lib.sh disable=SC1091
. "$SCRIPT_DIRECTORY/main-root-lib.sh"
# shellcheck source=main-only-lib.sh disable=SC1091
. "$SCRIPT_DIRECTORY/main-only-lib.sh"

usage() {
  printf 'usage: bash .gaia/scripts/%s --pr <N> [--check <worktree path>]\n' "$PROGRAM_NAME" >&2
}

refuse() { # <message>
  printf '%s: %s\n' "$PROGRAM_NAME" "$1" >&2
  exit 2
}

stop() { # <reason> <next step>
  printf 'Stopped: %s\nNext step: %s\n' "$1" "$2" >&2
  exit 1
}

pull_request=""
check_tree=""
check_only=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --pr)
      [ "$#" -ge 2 ] || { usage; exit 2; }
      pull_request=$2
      shift 2
      ;;
    --check)
      [ "$#" -ge 2 ] || { usage; exit 2; }
      check_only=true
      check_tree=$2
      shift 2
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done
case "$pull_request" in
  '' | *[!0-9]*) usage; exit 2 ;;
esac

main_root="$(gaia_resolve_main_root "$SCRIPT_DIRECTORY")" || exit 2

command -v gh >/dev/null 2>&1 || refuse "gh is not on PATH, so the merge cannot be confirmed. Nothing was changed."
pull_request_fields="$(cd "$main_root" && gh pr view "$pull_request" --json state,headRefName,headRefOid,isCrossRepository \
  --jq '[.state, .headRefName, .headRefOid, .isCrossRepository] | @tsv')" \
  || refuse "pull request #$pull_request cannot be read, so the merge cannot be confirmed. Nothing was changed."
IFS=$'\t' read -r pull_request_state branch merged_head from_fork <<<"$pull_request_fields"
if [ -z "$pull_request_state" ] || [ -z "${branch:-}" ] || [ -z "${merged_head:-}" ] || [ -z "${from_fork:-}" ]; then
  refuse "gh gave an incomplete answer for pull request #$pull_request. Nothing was changed."
fi

if [ "$pull_request_state" != MERGED ]; then
  stop "pull request #$pull_request is $pull_request_state, not MERGED. Nothing was changed." \
    "wait for the merge with bash .gaia/scripts/pr-wait-merge.sh --pr $pull_request, then run this again."
fi

default_branch="$(gaia_default_branch "$main_root")"
# Every path in a printed command is quoted, so it can be run as printed.
quoted_main_root="$(printf '%q' "$main_root")"
install_step="(cd $quoted_main_root && pnpm install --frozen-lockfile)"
# The fetch names the ref it updates, because a fetch by another session can
# rewrite FETCH_HEAD, which `git pull` reads, at any moment.
default_branch_refspec="+refs/heads/$default_branch:refs/remotes/origin/$default_branch"
pull_steps="git -C $quoted_main_root fetch origin $(printf '%q' "$default_branch_refspec") && git -C $quoted_main_root merge --ff-only $(printf '%q' "refs/remotes/origin/$default_branch"), then $install_step"
if [ "$branch" = "$default_branch" ]; then
  stop "pull request #$pull_request comes from a branch named $branch, which is this repository's default branch. Nothing was changed." \
    "clean up by hand: find which local branch and worktree held this work, and leave $branch alone."
fi

worktree_list="$(git -C "$main_root" worktree list --porcelain)" || refuse "the worktree list cannot be read. Nothing was changed."

# linked_tree_of <branch>: the linked worktree that has the branch checked out,
# or nothing. The first record is the main checkout.
linked_tree_of() {
  printf '%s\n' "$worktree_list" | awk -v wanted="branch refs/heads/$1" '
    /^worktree / { count++; path = substr($0, 10) }
    count > 1 && $0 == wanted { print path; exit }
  '
}

branch_exists() { git -C "$main_root" show-ref --verify --quiet "refs/heads/$branch"; }

tree="$(linked_tree_of "$branch")"

# A linked worktree on the merged commit without the branch checked out: its
# HEAD is detached, or its local branch has another name.
unmatched_tree="$(printf '%s\n' "$worktree_list" | awk -v head="HEAD $merged_head" -v matched="$tree" '
  /^worktree / { count++; path = substr($0, 10) }
  count > 1 && $0 == head && path != matched { print path; exit }
')"
nothing_found=false
if [ -z "$tree" ] && ! branch_exists; then nothing_found=true; fi

# report_unmatched: names what the cleanup did not find or did not remove.
report_unmatched() {
  if [ -n "$unmatched_tree" ] && [ ! -e "$unmatched_tree" ]; then
    # The removal check needs a work tree, so it cannot run on a deleted folder.
    # shellcheck disable=SC2016 # the backticks are printed, not run
    printf 'Left in place: git still lists a worktree at %s on the merged commit, but its folder is gone. Next step: run `git worktree remove %q`.\n' \
      "$unmatched_tree" "$unmatched_tree"
  elif [ -n "$unmatched_tree" ]; then
    # shellcheck disable=SC2016 # the backticks are printed, not run
    printf 'Left in place: the worktree at %s is on the merged commit but does not have %s checked out. Next step: run `bash %s/.gaia/scripts/worktree-removal-check.sh --tree %q --merged-head %s`, and only when it prints CLEAR remove the tree with `git worktree remove %q`.\n' \
      "$unmatched_tree" "$branch" "$quoted_main_root" "$unmatched_tree" "$merged_head" "$unmatched_tree"
  elif [ "$nothing_found" = true ]; then
    printf 'No local branch or worktree for %s was found, so there was none to remove.\n' "$branch"
  fi
}

if [ "$check_only" = true ]; then
  check_root="$(gaia_resolve_tree_root "$check_tree")" || refuse "$check_tree is not a git work tree. Nothing was changed."
  if [ -z "$tree" ] || [ "$(gaia_resolve_tree_root "$tree" 2>/dev/null)" != "$check_root" ]; then
    stop "$check_tree does not have $branch, the branch of pull request #$pull_request, checked out. Nothing was changed." \
      "check the pull request number, or switch the worktree back to $branch, then run this again. To keep this worktree, run this without --check instead."
  fi
fi

# The upstream ref is no help here: a fetch prunes it once GitHub deletes the
# branch. The merged pull request's own head outlives the branch.
if branch_exists; then
  if ! git -C "$main_root" cat-file -e "$merged_head^{commit}" 2>/dev/null; then
    git -C "$main_root" fetch --quiet origin "refs/pull/$pull_request/head" 2>/dev/null || true
  fi
  if ! git -C "$main_root" cat-file -e "$merged_head^{commit}" 2>/dev/null; then
    stop "the merged commit $merged_head is not available here, so $branch cannot be compared with it. Nothing was changed." \
      "check the connection to origin, then run this again."
  fi
  if ! git -C "$main_root" merge-base --is-ancestor "refs/heads/$branch" "$merged_head"; then
    if [ -n "$tree" ] && [ -f "$SCRIPT_DIRECTORY/kept-worktrees.sh" ]; then
      bash "$SCRIPT_DIRECTORY/kept-worktrees.sh" record --tree "$tree" --branch "$branch" \
        --why "commits pull request #$pull_request did not merge" --pull-request "$pull_request" >/dev/null 2>&1 || true
    fi
    printf 'Commits on %s that pull request #%s did not merge:\n' "$branch" "$pull_request" >&2
    git -C "$main_root" log --oneline "$merged_head..refs/heads/$branch" >&2
    stop "$branch holds work that was not merged. Nothing was changed${tree:+; the worktree stays at $tree}." \
      "to keep them, rename the branch from the main checkout with \`git branch -m $(printf '%q' "$branch") <new name>\` and open a pull request from it; otherwise delete them deliberately. Then run this again."
  fi
  # A fork's branch name says nothing about a local branch of that name: an
  # older one of this repository's own can be an ancestor of the merged head too.
  if [ "$from_fork" != false ] && [ "$(git -C "$main_root" rev-parse "refs/heads/$branch")" != "$merged_head" ]; then
    stop "pull request #$pull_request comes from a fork, and the local branch $branch is not at its merged commit $merged_head, so it may be another branch of the same name. Nothing was changed." \
      "check what $branch holds; if it is this pull request's work, delete it and its worktree by hand."
  fi
fi

if [ -n "$tree" ] && [ -e "$tree" ]; then
  check_status=0
  check_output="$(bash "$SCRIPT_DIRECTORY/worktree-removal-check.sh" --tree "$tree" --pull-request "$pull_request" --merged-head "$merged_head")" || check_status=$?
  if [ "$check_status" -ne 0 ]; then
    [ -z "$check_output" ] || printf '%s\n' "$check_output"
    exit "$check_status"
  fi
fi

if [ "$check_only" = true ]; then
  printf 'Nothing blocks removing the worktree at %s.\n' "$tree"
  exit 0
fi

run_from_inside_tree=false
if [ -n "$tree" ] && physical_tree="$(cd "$tree" 2>/dev/null && pwd -P)"; then
  case "$(pwd -P 2>/dev/null)/" in
    "$physical_tree"/*) run_from_inside_tree=true ;;
  esac
fi
# This copy of the script goes away with the tree, and so do the scripts beside it.
copy_is_in_tree=false
if [ -n "$tree" ] && [ "$(gaia_resolve_tree_root "$SCRIPT_DIRECTORY" 2>/dev/null)" = "$(gaia_resolve_tree_root "$tree" 2>/dev/null)" ]; then
  copy_is_in_tree=true
fi
main_copy="$main_root/.gaia/scripts/$PROGRAM_NAME"

# Checked first: a command naming the main checkout's copy cannot run without it.
if { [ "$run_from_inside_tree" = true ] || [ "$copy_is_in_tree" = true ]; } && [ ! -f "$main_copy" ]; then
  # A pull moves whatever branch is checked out, which may be a peer's.
  if [ "$(git -C "$main_root" rev-parse --abbrev-ref HEAD 2>/dev/null)" = "$default_branch" ]; then
    next_step="run $pull_steps, then, from the main checkout, bash $(printf '%q' "$main_copy") --pr $pull_request."
  else
    next_step="delete nothing and report that the cleanup is still to do: the main checkout is not on $default_branch, so do not pull it."
  fi
  stop "the main checkout has no $PROGRAM_NAME yet, and this run is from inside the worktree it would remove or uses that worktree's copy. Nothing was changed." "$next_step"
fi

# A Claude session that started in the tree cannot leave it, and every later
# command of a session whose directory is gone is refused.
if [ "$run_from_inside_tree" = true ]; then
  stop "this command runs from inside the worktree it would remove, $tree. Nothing was changed." \
    "a Claude session first calls ExitWorktree({action: \"keep\"}) and runs the command only once that returned it to the main checkout, with no cd in front of it. A session that cannot leave this worktree keeps it, finishes its other steps, and gives the user this command to run from the main checkout once the session is closed. A person at a shell runs it from the main checkout now: bash $quoted_main_root/.gaia/scripts/$PROGRAM_NAME --pr $pull_request"
fi

if [ "$copy_is_in_tree" = true ]; then
  exec bash "$main_copy" --pr "$pull_request"
fi

main_branch="$(git -C "$main_root" rev-parse --abbrev-ref HEAD)" || refuse "the main checkout's branch cannot be read. Nothing was changed."

if [ "$main_branch" = "$branch" ]; then
  # A failed status prints nothing to stdout, which would read as no changes.
  if ! tracked_changes="$(git -C "$main_root" status --porcelain --untracked-files=no)"; then
    refuse "git status failed in the main checkout, so whether it holds uncommitted changes is unknown. Nothing was changed."
  fi
  if [ -n "$tracked_changes" ]; then
    git -C "$main_root" status --short --untracked-files=no >&2
    stop "the main checkout is on $branch with uncommitted changes. Nothing was changed." \
      "commit those changes to a new branch, or discard them, then run this again."
  fi
  if [ -n "$(linked_tree_of "$default_branch")" ]; then
    stop "a linked worktree holds $default_branch, so the main checkout cannot check it out. Nothing was deleted." \
      "move that worktree off $default_branch, then run this again."
  fi
fi

# Everything below is safe to do in one order: the branch is proven merged above.
if [ -n "$tree" ]; then
  if ! git -C "$main_root" worktree remove --force "$tree"; then
    # A removal that fails while deleting files still drops git's record of the
    # tree, so no later run can find what is left on disk.
    if remaining_list="$(git -C "$main_root" worktree list --porcelain)" \
      && ! grep -qxF -- "worktree $tree" <<<"$remaining_list" && [ -e "$tree" ]; then
      stop "git no longer lists the worktree at $tree but could not delete all of it. The branch was not deleted." \
        "check that directory for anything to keep, delete it by hand, then run this again."
    fi
    stop "git could not remove the worktree at $tree. The branch was not deleted." \
      "read git's message above. A lock names the session using the tree: close that session, or once its process has exited run git -C $quoted_main_root worktree unlock $(printf '%q' "$tree"), then run this again."
  fi
  printf 'Removed the worktree at %s.\n' "$tree"
fi

if [ "$main_branch" = "$branch" ]; then
  git -C "$main_root" checkout "$default_branch" \
    || stop "the main checkout could not move to $default_branch. Nothing was deleted." \
      "read git's message above, then run this again."
  main_branch=$default_branch
fi

if branch_exists; then
  git -C "$main_root" branch -D "$branch" \
    || stop "git could not delete $branch." "read git's message above, then run this again."
fi
bash "$SCRIPT_DIRECTORY/state-cleanup.sh" --branch "$branch"
git -C "$main_root" fetch --prune origin \
  || printf 'The fetch failed, so origin/%s may still be listed. The next git fetch --prune removes it.\n' "$branch" >&2

report_unmatched

if [ "$main_branch" != "$default_branch" ]; then
  if [ "$main_branch" = HEAD ]; then
    main_state="has a detached HEAD, which may be a peer session's"
  else
    main_state="is on $main_branch, which is not $default_branch"
  fi
  # A pull moves whatever is checked out, so the steps wait for the default branch.
  printf 'Cleaned up after pull request #%s. The main checkout %s: skipped the pull and the install. Next steps, only once the main checkout is back on %s: %s.\n' \
    "$pull_request" "$main_state" "$default_branch" "$pull_steps"
  exit 0
fi

head_before_pull="$(git -C "$main_root" rev-parse HEAD)"
{ git -C "$main_root" fetch --quiet origin "$default_branch_refspec" \
  && git -C "$main_root" merge --quiet --ff-only --end-of-options "refs/remotes/origin/$default_branch"; } \
  || stop "The pull failed. $branch is already cleaned up, and no work was lost: pull request #$pull_request merged all of it." "finish by hand: $pull_steps."

# An install rewrites .modules.yaml, so a newer lockfile was pulled by hand or
# its install failed. The subshell matters: Node cannot start in a directory
# that was removed, which the caller's may be, even with `pnpm -C`.
lockfile="$main_root/pnpm-lock.yaml"
modules_directory="$main_root/node_modules"
owed_install=""
if ! git -C "$main_root" diff --quiet "$head_before_pull" HEAD -- pnpm-lock.yaml \
  || { [ -d "$modules_directory" ] && [ "$lockfile" -nt "$modules_directory/.modules.yaml" ]; }; then
  (cd "$main_root" && pnpm install --frozen-lockfile) \
    || stop "The install failed. $branch and its worktree are already cleaned up, and the main checkout is pulled." \
      "run $install_step and read its output."
elif [ -f "$lockfile" ] && [ ! -d "$modules_directory" ]; then
  # A failed install can leave no folder to date, and so can a checkout that
  # was never installed, so this reports and does not install.
  owed_install=" Its dependencies are not installed. Next step: $install_step."
fi
printf 'Cleaned up after pull request #%s. The main checkout was pulled to origin/%s.%s\n' "$pull_request" "$default_branch" "$owed_install"
