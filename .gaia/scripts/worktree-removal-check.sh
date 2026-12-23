#!/usr/bin/env bash
# shellcheck shell=bash
#
# worktree-removal-check.sh: the stop that runs before a merged worktree is
# removed. merge-cleanup.sh runs it for the post-merge cleanup, which removes
# with `git worktree remove --force` or `ExitWorktree({action: "remove",
# discard_changes: true})`, and both destroy whatever the tree still holds. Run it by any path that resolves; the
# spelling below assumes a shell at the checkout root:
#   bash .gaia/scripts/worktree-removal-check.sh --tree <absolute worktree path>
# merge-cleanup.sh adds `--pull-request <n>`, which only goes into the record,
# and `--merged-head <commit>`, the head of the merged pull request.
#
# Exit codes:
#   0   CLEAR   nothing in the tree is lost by removing it
#   1   a block per condition that holds, then the tree path and one
#       `Next step:` line per block:
#         DIRTY     a `git status --porcelain` line (untracked files count,
#                   whatever the user's git config hides; ignored files never
#                   do), and an `Unpushed:` line when HEAD holds a commit that
#                   neither the branch's upstream nor the merged head holds
#   2   a refusal rather than a verdict: a usage error, the path is not a
#       git work tree, or git cannot read its status or count its commits
#
# On exit 1 it also records the tree in the kept-worktree ledger through
# kept-worktrees.sh beside it, whose session-start reminder lists the tree.
# The record's status is ignored: a ledger that cannot be written never changes
# the stop, its output, or its exit code.
#
#   bash .gaia/scripts/worktree-removal-check.sh --removal-step --tree <path> --branch <branch>
# prints only the deliberate-removal clause, and `--keep-step` in its place only
# the clause that keeps the work: the one wording of each, for that reminder to
# reuse. The branch `HEAD` means a detached tree, which has none.
#
# `.gaia-backup/` is never consulted: it is gitignored, and after the merge its
# pre-image is the worktree's base commit, which git still holds.
#
# Without `--merged-head`, the unpushed half runs only while the branch's
# upstream ref exists. After a squash merge that deletes the remote branch, a
# fetch prune removes that ref, and the branch's commits cannot be told from
# unpushed ones; counting them would stop every such cleanup.
#
# A plain literal-path script so a session inside the worktree can run it as
# one command: the runtime refuses a captured substitution on the command
# line there.
#
# Bash 3.2 compatible. Never `cd`.

set -u

usage() {
  printf 'usage: worktree-removal-check.sh --tree <absolute worktree path> [--pull-request <n>] [--merged-head <commit>]\n       worktree-removal-check.sh --removal-step|--keep-step --tree <path> --branch <branch>\n' >&2
}

removal_step() { # <tree> <branch>
  local branch_command=""
  [ "$2" = HEAD ] || branch_command=$(printf " then \`git branch -D %q\`" "$2")
  printf "remove the worktree deliberately from the main checkout with \`git worktree remove --force %q\`%s, knowing --force discards what it holds.\n" "$1" "$branch_command"
}

keep_step() { # <tree> <branch>
  if [ "$2" = HEAD ]; then
    printf "create a branch with \`git -C %q switch -c <new name>\`" "$1"
  else
    printf "rename the branch from the main checkout with \`git branch -m %q <new name>\`" "$2"
  fi
  printf ' and commit what is uncommitted\n'
}

here=${BASH_SOURCE[0]%/*}
[ "$here" != "${BASH_SOURCE[0]}" ] || here=.

tree=""
branch=""
pull_request=""
merged_head=""
print_step=""
while [ $# -gt 0 ]; do
  case "$1" in
    --pull-request)
      [ $# -ge 2 ] || { usage; exit 2; }
      pull_request=$2
      shift 2
      ;;
    --merged-head)
      [ $# -ge 2 ] || { usage; exit 2; }
      merged_head=$2
      shift 2
      ;;
    --tree)
      [ $# -ge 2 ] || { usage; exit 2; }
      tree=$2
      shift 2
      ;;
    --branch)
      [ $# -ge 2 ] || { usage; exit 2; }
      branch=$2
      shift 2
      ;;
    --removal-step | --keep-step)
      print_step=$1
      shift
      ;;
    *)
      usage
      exit 2
      ;;
  esac
done

[ -n "$tree" ] || { usage; exit 2; }

if [ -n "$print_step" ]; then
  [ -n "$branch" ] || { usage; exit 2; }
  if [ "$print_step" = --keep-step ]; then keep_step "$tree" "$branch"; else removal_step "$tree" "$branch"; fi
  exit 0
fi

if [ "$(git -C "$tree" rev-parse --is-inside-work-tree 2>/dev/null)" != true ]; then
  printf 'worktree-removal-check: %s is not a git work tree\n' "$tree" >&2
  exit 2
fi

# A failed status prints nothing to stdout, which would read as a clean tree.
# The flag overrides status.showUntrackedFiles, which can hide untracked files.
if ! dirty=$(git -C "$tree" status --porcelain --untracked-files=normal); then
  printf 'worktree-removal-check: git status failed in %s, so what it holds is unknown. Keep the worktree.\n' "$tree" >&2
  exit 2
fi

unpushed_line=""
upstream=$(git -C "$tree" rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null) || upstream=""
held_by=()
[ -z "$upstream" ] || held_by+=('@{upstream}')
[ -z "$merged_head" ] || held_by+=("$merged_head")
if [ "${#held_by[@]}" -gt 0 ]; then
  if ! ahead=$(git -C "$tree" rev-list --count HEAD --not ${held_by[@]+"${held_by[@]}"} --); then
    printf 'worktree-removal-check: the commits in %s cannot be counted, so whether it holds unpushed work is unknown. Keep the worktree.\n' "$tree" >&2
    exit 2
  fi
  if [ "$ahead" -gt 0 ]; then
    unpushed_line="Unpushed: $ahead commit(s) ahead of $upstream${upstream:+${merged_head:+ and }}${merged_head:+the merged commit}"
  fi
fi

if [ -z "$dirty" ] && [ -z "$unpushed_line" ]; then
  printf 'CLEAR\n'
  exit 0
fi

branch=$(git -C "$tree" rev-parse --abbrev-ref HEAD 2>/dev/null || printf '<branch>')

why=""
[ -z "$dirty" ] || why="uncommitted changes"
[ -z "$unpushed_line" ] || why="${why:+$why, }$ahead unpushed commit(s)"
if [ -f "$here/kept-worktrees.sh" ]; then
  bash "$here/kept-worktrees.sh" record --tree "$tree" --branch "$branch" --why "$why" \
    --pull-request "$pull_request" >/dev/null 2>&1 || true
fi

if [ -n "$dirty" ] || [ -n "$unpushed_line" ]; then
  printf 'DIRTY\n'
  [ -z "$dirty" ] || printf '%s\n' "$dirty"
  [ -z "$unpushed_line" ] || printf '%s\n' "$unpushed_line"
fi
printf 'Worktree: %s\n' "$tree"
if [ -n "$dirty" ] || [ -n "$unpushed_line" ]; then
  printf 'Next step: to keep that work, %s, open a pull request from that branch, and re-run the cleanup. To lose it, discard it and re-run the cleanup, or %s' "$(keep_step "$tree" "$branch")" "$(removal_step "$tree" "$branch")"
  printf '\n'
fi
exit 1
