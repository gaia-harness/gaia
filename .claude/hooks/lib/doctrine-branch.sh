#!/usr/bin/env bash
# shellcheck disable=SC2034,SC2154  # globals shared with the sourcing hook
# doctrine-branch.sh: the repository reads of workflow-doctrine-inject.sh (the
# tree's branch, the default branch, and the key they give). Sourced, never
# executed.
#
# Both functions read the hook's globals ($tree, $scripts) and set globals. A
# non-zero return means a read failed and the hook injects nothing.

# doctrine_read_branch: sets $linked (a linked worktree), $common (the common git
# directory), $raw (the current branch, empty when detached),
# $normalized_branch_name, $default and $inject.
#
# Repository state is read from git's on-disk layout after one git call, which
# costs a third of the git processes the plumbing commands would. A reftable
# repository or any HEAD this reader does not recognize falls back to git.
doctrine_read_branch() {
  local git_directory commondir_content headline head_ok exit_status default_branch_reference
  git_directory=$(git -C "$tree" rev-parse --absolute-git-dir 2>/dev/null) || return 1
  [ -n "$git_directory" ] || return 1

  # A linked worktree's git dir carries a commondir file; the main checkout's
  # does not.
  linked=0
  common="$git_directory"
  if [ -f "$git_directory/commondir" ]; then
    linked=1
    commondir_content=""
    IFS= read -r commondir_content <"$git_directory/commondir" || true
    case "$commondir_content" in
      "") return 1 ;;
      /*) common="$commondir_content" ;;
      *) common="$git_directory/$commondir_content" ;;
    esac
  fi

  raw=""
  head_ok=0
  if [ ! -d "$common/reftable" ]; then
    headline=""
    IFS= read -r headline <"$git_directory/HEAD" || true
    case "$headline" in
      "ref: refs/heads/.invalid") ;;
      "ref: refs/heads/"?*) raw="${headline#ref: refs/heads/}"; head_ok=1 ;;
      "ref: "*) ;;
      *[!0-9a-f]* | "") ;;
      *) head_ok=1 ;;
    esac
  fi
  if [ "$head_ok" = 0 ]; then
    # symbolic-ref exits 1 on a detached HEAD and 128 outside a repository.
    exit_status=0
    raw=$(git -C "$tree" symbolic-ref --quiet --short HEAD 2>/dev/null) || exit_status=$?
    case "$exit_status" in
      0) ;;
      1) raw="" ;;
      *) return 1 ;;
    esac
  fi

  # Names that survive normalization unchanged skip the library.
  normalized_branch_name=""
  if [ -n "$raw" ]; then
    case "$raw" in
      worktree-* | *+*)
        # shellcheck source=/dev/null
        . "$scripts/branch-name-lib.sh" 2>/dev/null || return 1
        type gaia_branch_normalize >/dev/null 2>&1 || return 1
        normalized_branch_name=$(gaia_branch_normalize "$raw") || return 1
        ;;
      *) normalized_branch_name="$raw" ;;
    esac
  fi

  # The default branch, by the ledger's own rules: origin/HEAD's target, else
  # main, else master, else main. Rules one and two are file reads (a loose main
  # ref); the ledger's function answers anything they leave open, such as a
  # packed main or a master default.
  default=""
  if [ -n "$normalized_branch_name" ] && [ "$normalized_branch_name" != HEAD ]; then
    default_branch_reference=""
    if [ -d "$common/reftable" ]; then
      default_branch_reference=$(git -C "$tree" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null) || default_branch_reference=""
    else
      if [ -f "$common/refs/remotes/origin/HEAD" ]; then
        IFS= read -r default_branch_reference <"$common/refs/remotes/origin/HEAD" || default_branch_reference=""
      fi
      case "$default_branch_reference" in "ref: "*) default_branch_reference="${default_branch_reference#ref: }" ;; *) default_branch_reference="" ;; esac
    fi
    default_branch_reference="${default_branch_reference#refs/remotes/origin/}"
    if [ -n "$default_branch_reference" ]; then
      default="$default_branch_reference"
    elif [ "$normalized_branch_name" = main ]; then
      default=main
    elif [ ! -d "$common/reftable" ] && { [ -f "$common/refs/heads/main" ] || [ -f "$common/refs/remotes/origin/main" ]; }; then
      default=main
    else
      # shellcheck source=/dev/null
      . "$scripts/usage-lib.sh" 2>/dev/null || return 1
      type gaia_usage_default_branch >/dev/null 2>&1 || return 1
      default=$(gaia_usage_default_branch "$tree") || return 1
    fi
  fi

  # A linked worktree injects whatever its branch.
  inject="$linked"
  if [ -n "$normalized_branch_name" ] && [ "$normalized_branch_name" != HEAD ] && [ "$normalized_branch_name" != "$default" ]; then inject=1; fi
  return 0
}

# doctrine_derive_key <session id>: sets $key and $state_folder (the branch's run
# folder, empty when the branch has none). Needs doctrine_read_branch first.
#
# The key mirrors the ledger's key derivation: detached, an agent worktree
# branch, and the default branch are session spend.
doctrine_derive_key() {
  type gaia_usage_valid_reference >/dev/null 2>&1 || {
    # shellcheck source=/dev/null
    . "$scripts/usage-lib.sh" 2>/dev/null || return 1
  }
  type gaia_usage_valid_reference >/dev/null 2>&1 || return 1
  case "$raw" in
    "" | worktree-agent-*) key="session:$1" ;;
    *)
      if [ -z "$normalized_branch_name" ] || [ "$normalized_branch_name" = HEAD ] || [ "$normalized_branch_name" = "$default" ]; then
        key="session:$1"
      else
        key=$(gaia_usage_branch_key "$normalized_branch_name") || return 1
      fi
      ;;
  esac
  case "$key" in
    branch:%* | session:*) state_folder="" ;;
    *) state_folder="${key#branch:}" ;;
  esac
  return 0
}
