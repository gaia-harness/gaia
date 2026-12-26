#!/usr/bin/env bash
# rm-scratch-paths.sh: the absolute paths block-rm-rf.sh lets a flagged `rm`
# remove, and the next step its absolute-path refusal names. block-rm-rf.sh
# sources it from the lib/ folder beside itself; it is never run on its own and
# does no work at source time.
#
# Bash 3.2 compatible (macOS default).

# _rm_whitelisted_absolute <token> <whitelist_tsv>
# True when <token> is the ABSOLUTE spelling of a registry-declared safe-scratch path:
#   /<non-empty parent>/<base>/<child>   for any base, or
#   /<non-empty parent>/<base>           for a base whose whole directory is deletable.
# <whitelist_tsv> is `path<TAB>children_only` lines, read once per invocation and passed
# in so this helper stays pure and testable with a synthetic list. Empty input matches
# nothing (return 1): an unresolved whitelist lets an absolute scratch path fall to the
# absolute-path deny rather than be allowed on a list that could not be read -- the safe
# direction for this deny guard. Absolute-only by construction: a relative scratch path is
# not caught by any deny arm and reaches the catch-all allow, so it needs no arm here (and
# this is what preserves the abs-allows / rel-denies asymmetry on <base>/node_modules).
_rm_whitelisted_absolute() {
  local token="$1" tsv="$2" base children_only
  [[ -n "$tsv" ]] || return 1
  while IFS=$'\t' read -r base children_only; do
    [[ -n "$base" ]] || continue
    case "$token" in
      /?*/"$base"/*) return 0 ;;
    esac
    if [[ "$children_only" != true ]]; then
      case "$token" in
        /?*/"$base") return 0 ;;
      esac
    fi
  done <<<"$tsv"
  return 1
}

# _rm_in_session_scratchpad <token> <uid> <temp_root>...
# True when <token> is strictly inside a Claude Code session scratchpad under one of the
# temp roots: <temp_root>/claude-<uid>/<one or more segments>/scratchpad/<child>. Claude
# Code tells every session to keep its temporary files there, and GAIA's own dispatch
# rule pre-clears output paths with `rm -f`, so denying it denied a prescribed spelling.
# The scratchpad directory itself, the claude-<uid> directory, and the temp root stay
# denied: only a child matches. An empty <uid> matches nothing, the safe direction. An absolute
# `..` escape never reaches this helper: the traversal arm in `_rm_judge_segment` denies it first.
_rm_in_session_scratchpad() {
  local token="$1" user_id="$2" temporary_root
  shift 2
  [[ -n "$user_id" ]] || return 1
  for temporary_root in "$@"; do
    while [[ "$temporary_root" == */ ]]; do
      temporary_root=${temporary_root%/}
    done
    [[ -n "$temporary_root" ]] || continue
    case "$token" in
      "$temporary_root/claude-$user_id/"?*"/scratchpad/"?*) return 0 ;;
    esac
  done
  return 1
}

# _rm_in_gaia_temporary_folder <token> <tmpdir>
# True when <token> is a folder a GAIA run made with `mktemp -d
# "${TMPDIR:-/tmp}/gaia-<word>.XXXXXX"` when the session lists no scratchpad: a
# direct child of <tmpdir> or of /tmp whose name is that template. /tmp counts
# even when <tmpdir> names another folder. Nothing deeper matches, and neither
# does any other name. The parent is compared by its physical path, so a symlinked
# parent that leads elsewhere does not match, and a token that is itself a symlink
# never matches. <tmpdir> and its physical ancestors never match, even when the
# name fits the template (a TMPDIR made with the same template under /tmp, or a
# TMPDIR inside such a folder). An absolute `..` path never reaches this helper, because
# the traversal arm in `_rm_judge_segment` denies it first.
_rm_in_gaia_temporary_folder() {
  local token="$1" temporary_directory="$2" name parent parent_physical root root_physical temporary_physical
  local template='^gaia-[a-z0-9]+(-[a-z0-9]+)*\.[A-Za-z0-9]{6}$'
  while [[ "$token" == */ ]]; do
    token=${token%/}
  done
  [[ "$token" == /?* ]] || return 1
  name=${token##*/}
  [[ "$name" =~ $template ]] || return 1
  [[ ! -L "$token" ]] || return 1
  parent=${token%/*}
  [[ -n "$parent" ]] || return 1
  parent_physical="$(cd -P -- "$parent" 2>/dev/null && pwd -P)" || return 1
  [[ "$parent_physical" != / ]] || return 1
  # Compared by inode, not spelling: a case-insensitive disk takes another case of
  # the name as the same folder. A TMPDIR that does not exist yet walks up its own
  # spelling instead.
  if [[ -n "$temporary_directory" ]]; then
    temporary_physical="$(cd -P -- "$temporary_directory" 2>/dev/null && pwd -P)" \
      || temporary_physical=$temporary_directory
    while [[ "$temporary_physical" == /?* ]]; do
      [[ "$temporary_physical" -ef "$token" ]] && return 1
      temporary_physical=${temporary_physical%/*}
    done
  fi
  for root in "$temporary_directory" /tmp; do
    [[ -n "$root" ]] || continue
    root_physical="$(cd -P -- "$root" 2>/dev/null && pwd -P)" || continue
    [[ "$parent_physical" == "$root_physical" ]] && return 0
  done
  return 1
}

# _rm_whitelist_hint <whitelist_tsv> [<extra_root>]
# The next step for an absolute-path deny: the scratch roots an absolute spelling may
# remove, read from the same list `_rm_whitelisted_absolute` matches against, so the
# message and the allow cannot disagree. <extra_root> is the session scratchpad's display
# form, appended last. The hint always ends by naming the GAIA temp folder
# `_rm_in_gaia_temporary_folder` allows, which is removable whole but holds no
# removable path.
_rm_whitelist_hint() {
  local tsv="$1" extra_root="${2:-}" base children_only roots=""
  if [[ -n "$tsv" ]]; then
    while IFS=$'\t' read -r base children_only; do
      [[ -n "$base" ]] || continue
      if [[ "$children_only" == true ]]; then
        roots="${roots:+$roots, }$base/*"
      else
        roots="${roots:+$roots, }$base"
      fi
    done <<<"$tsv"
  fi
  [[ -n "$extra_root" ]] && roots="${roots:+$roots, }$extra_root"
  [[ -n "$roots" ]] && printf ' An absolute path is removable only inside a scratch root: %s.' "$roots"
  printf '%s' " Also removable whole: a direct child of TMPDIR or /tmp named gaia-<word>.XXXXXX."
}

# _rm_repository_relative_hint <token> <repository_root>...
# The other next step for an absolute-path deny: when <token> sits strictly inside one of
# the roots, the repo-relative spelling of it, which the absolute-path arm never judges.
# The caller passes the root's logical and physical spellings, because the path Claude
# types and the hook's own location can differ by a symlink (/tmp and /private/tmp on
# macOS). The hint names a spelling, never a verdict: the relative form still meets every
# other arm, so `.git`, `.claude`, and `node_modules` stay denied in it. Prints nothing
# when no root contains the token, or when every root is empty.
_rm_repository_relative_hint() {
  local token="$1" root
  shift
  for root in "$@"; do
    [[ -n "$root" && "$root" != / ]] || continue
    case "$token" in
      "$root/"?*)
        printf " From the repository root, its repo-relative spelling '%s' is judged by the relative-path rules instead." "${token#"$root/"}"
        return 0
        ;;
    esac
  done
  return 0
}
