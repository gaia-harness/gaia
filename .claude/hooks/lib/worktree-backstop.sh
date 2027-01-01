# shellcheck shell=bash
# shellcheck disable=SC2034,SC2154  # globals shared with the sourcing hook
# Sourced by workflow-doctrine-inject.sh, only when the Bash command it just saw
# armed `git worktree add`; the hook's header owns what the backstop is for.
# compute_backstop reads $worktree_add_view, $cwd, $scripts and $run, and sets
# $lead_text and $lead_text_pending, which the hook prints.

# split_words <- the words of the first command in $1: quotes stripped, stopping
# at the first unquoted separator or redirection. Returns 1 for text it cannot
# split faithfully (a backslash, an unterminated quote).
split_command_words() {
  split_words=()
  local text=$1 index=0 length=${#1} character quote="" word="" in_word=0
  while [ "$index" -lt "$length" ]; do
    character=${text:index:1}
    index=$((index + 1))
    if [ -n "$quote" ]; then
      if [ "$character" = "$quote" ]; then quote=""; else word="$word$character"; fi
      continue
    fi
    case "$character" in
      '"' | "'") quote=$character; in_word=1 ;;
      ' ' | $'\t')
        if [ "$in_word" = 1 ]; then split_words+=("$word"); word=""; in_word=0; fi
        ;;
      ';' | '&' | '|' | $'\n' | ')' | '<' | '>' | '`') break ;;
      \\) return 1 ;;
      *) word="$word$character"; in_word=1 ;;
    esac
  done
  [ -z "$quote" ] || return 1
  if [ "$in_word" = 1 ]; then split_words+=("$word"); fi
  return 0
}

# resolve_physical <path> <base> prints the physical absolute path, a relative
# <path> taken against <base>; fails when the directory does not exist.
resolve_physical() {
  local candidate=$1
  case "$candidate" in /*) ;; *) candidate="$2/$candidate" ;; esac
  (CDPATH="" cd -P "$candidate" 2>/dev/null && pwd -P)
}

# Decides whether the Bash command just run added a linked worktree under a
# .claude/worktrees/ directory and, if so, builds $lead_text. Advisory only: a
# command it cannot parse, a path git does not list, or a tree elsewhere leaves
# $lead_text empty. The repository and the relative-path base come from the -C
# directory or the payload cwd, never this process's own.
compute_backstop() {
  local invocation_regex tail_text base_directory repo_directory word target_word target
  local count index porcelain line record record_physical in_match=0 branch="" detached=0
  local branch_known=0 needs_rename=0 tree_text rename_text
  invocation_regex=$'(^|&&|;|\\|\\||\\||\n|\\$\\()[[:space:]]*(git([[:space:]]+-C[[:space:]]+("[^"]*"|\'[^\']*\'|[^[:space:]]+))*[[:space:]]+worktree[[:space:]]+add)([[:space:]]|$)'
  [[ $worktree_add_view =~ $invocation_regex ]] || return 0
  tail_text=${worktree_add_view#*"${BASH_REMATCH[0]}"}
  split_command_words "${BASH_REMATCH[2]} ${tail_text:0:2048}" || return 0
  count=${#split_words[@]}

  base_directory=${cwd:-$PWD}
  case "$base_directory" in /*) ;; *) return 0 ;; esac
  repo_directory=$base_directory
  index=1
  while [ "$index" -lt "$count" ]; do
    case "${split_words[index]}" in
      -C)
        index=$((index + 1))
        [ "$index" -lt "$count" ] || return 0
        repo_directory=$(resolve_physical "${split_words[index]}" "$repo_directory") || return 0
        index=$((index + 1))
        ;;
      worktree) break ;;
      *) return 0 ;;
    esac
  done
  [ "${split_words[index]:-}" = worktree ] && [ "${split_words[index + 1]:-}" = add ] || return 0
  index=$((index + 2))

  target_word=""
  while [ "$index" -lt "$count" ]; do
    word=${split_words[index]}
    index=$((index + 1))
    case "$word" in
      -b | -B | --reason) index=$((index + 1)) ;;
      --) target_word=${split_words[index]:-}; break ;;
      -*) ;;
      *) target_word=$word; break ;;
    esac
  done
  [ -n "$target_word" ] || return 0
  case "$target_word" in *'$'* | *'`'* | '~'*) return 0 ;; esac
  target=$(resolve_physical "$target_word" "$repo_directory") || return 0
  case "$target" in */.claude/worktrees/?*) ;; *) return 0 ;; esac
  case "$target" in *'"'* | *\\* | *'$'* | *'`'* | *$'\n'*) return 0 ;; esac

  # The porcelain record is the authority that the add succeeded and for the
  # branch the tree holds.
  porcelain=$(git -C "$repo_directory" worktree list --porcelain 2>/dev/null) || return 0
  while IFS= read -r line; do
    case "$line" in
      "worktree "*)
        [ "$in_match" = 1 ] && break
        record=${line#worktree }
        if [ "$record" = "$target" ]; then
          in_match=1
        else
          case "$record" in
            */.claude/worktrees/?*)
              record_physical=$(resolve_physical "$record" /) || record_physical=""
              [ "$record_physical" = "$target" ] && in_match=1
              ;;
          esac
        fi
        ;;
      "branch refs/heads/"*) [ "$in_match" = 1 ] && branch=${line#branch refs/heads/} ;;
      detached) [ "$in_match" = 1 ] && detached=1 ;;
      "") [ "$in_match" = 1 ] && break ;;
    esac
  done <<<"$porcelain"
  [ "$in_match" = 1 ] || return 0

  needs_rename=1
  if [ "$detached" = 0 ] && [ -n "$branch" ]; then
    branch_known=1
    # shellcheck source=/dev/null
    . "$scripts/branch-name-lib.sh" 2>/dev/null || return 0
    type gaia_branch_validate >/dev/null 2>&1 || return 0
    if gaia_branch_validate "$branch" >/dev/null 2>&1; then needs_rename=0; fi
  fi
  # A branch name outside the usual grammar is never echoed into context.
  case "$branch" in *[!A-Za-z0-9._/+-]*) branch_known=0 ;; esac

  if [ "$branch_known" = 1 ]; then
    tree_text="A git worktree exists at $target on branch $branch."
  elif [ "$detached" = 1 ] || [ -z "$branch" ]; then
    tree_text="A git worktree exists at $target on a detached HEAD."
  else
    tree_text="A git worktree exists at $target on a branch whose name is not shown here."
  fi
  lead_text="$tree_text If this session has not entered it, nothing has provisioned it: call EnterWorktree({path: \"$target\"}) before working there, because entering provisions the tree and keeps audit markers and tools off the main checkout. The full lifecycle is in .claude/skills/gaia/references/work-lifecycle.md."
  if [ "$needs_rename" = 1 ]; then
    if [ "$detached" = 1 ] || [ -z "$branch" ]; then
      rename_text="Before the first push, mint a name with: $run .gaia/scripts/branch-name-lib.sh name adhoc --type <type> --slug \"<slug>\" and give the tree a branch: git -C \"$target\" switch -c <minted name>"
    else
      if [ "$branch_known" = 1 ]; then rename_text="$branch"; else rename_text="<current branch>"; fi
      rename_text="This branch is not a minted name; before the first push, mint one with: $run .gaia/scripts/branch-name-lib.sh name adhoc --type <type> --slug \"<slug>\" and rename it: git -C \"$target\" branch -m $rename_text <minted name>"
    fi
    lead_text="$lead_text"$'\n'"$rename_text"
  fi
  lead_text_pending=1
}
