# shellcheck shell=bash
#
# Per-branch keying, the run folder path, the lookup of a branch's checkout, a
# file lock, the interactive-session check and the
# `audit-accept <pr> <n>: <reason>` line grammar, shared by the hooks and
# scripts that key work by branch.
#
# Sourcing defines functions only and runs no external command, so it is safe
# under `set -u` with PATH empty; gaia_loop_parse_line uses builtins only,
# because the grant hook classifies every prompt before it may call jq or git.
# Bash 3.2 compatible. Never `cd`s.
#
# Exit statuses shared by the functions below: 1 absent or refused, 4 detached
# HEAD, 5 not keyable, 6 a required tool (git) is missing.

_gaia_loop_library_directory="${BASH_SOURCE[0]%/*}"
[ "$_gaia_loop_library_directory" = "${BASH_SOURCE[0]}" ] && _gaia_loop_library_directory="."
# shellcheck source=/dev/null
. "$_gaia_loop_library_directory/branch-name-lib.sh"
# shellcheck source=/dev/null
. "$_gaia_loop_library_directory/main-root-lib.sh"
# shellcheck source=/dev/null
. "$_gaia_loop_library_directory/exclusive-lock-lib.sh"
unset _gaia_loop_library_directory

# Git with the repository-discovery overrides stripped, so an ambient GIT_DIR
# (a git hook, a `rebase -x` step) cannot point a read at another repository.
_gaia_loop_git() {
  env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE git "$@"
}

# The normalized-key rule: what may name a per-branch path. A `..`, an
# empty segment or an edge slash would let a branch name climb out of, or
# alias a sibling inside, the folder it keys.
_gaia_loop_keyable() {
  local LC_ALL=C key="${1-}"
  [[ "$key" =~ ^[A-Za-z0-9._/-]{1,128}$ ]] || return 1
  case "$key" in
    *..* | *//* | /* | */) return 1 ;;
  esac
  return 0
}

# gaia_loop_key <audited-root>: the normalized branch key B.
gaia_loop_key() {
  local root="${1-}" raw branch_key
  command -v git >/dev/null 2>&1 || return 6
  raw="$(_gaia_loop_git -C "$root" branch --show-current 2>/dev/null)" || return 5
  [ -n "$raw" ] || return 4
  branch_key="$(gaia_branch_normalize "$raw")"
  _gaia_loop_keyable "$branch_key" || return 5
  printf '%s\n' "$branch_key"
}

# gaia_loop_run_directory <main-root> <B>: the execution run folder for B.
gaia_loop_run_directory() {
  printf '%s/.gaia/local/runs/%s\n' "$1" "$2"
}

# gaia_loop_lock <file> <deadline-epoch>: take `<file>.lock` through
# gaia_exclusive_lock_take. A lock older than a minute belongs to a
# writer that died: every writer holds it for a few jq calls, far below that,
# so it is broken once. rc 1 when the deadline passes. The caller re-reads the
# file after this returns.
gaia_loop_lock() {
  local file="${1-}" deadline="${2-}" lock broke=0 now
  lock="$file.lock"
  case "$deadline" in '' | *[!0-9]*) return 1 ;; esac
  mkdir -p "${file%/*}" 2>/dev/null || return 1
  while :; do
    gaia_exclusive_lock_take "$lock" && return 0
    if [ "$broke" -eq 0 ] && [ -n "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then
      rmdir "$lock" 2>/dev/null || rm -rf "$lock"
      broke=1
      continue
    fi
    now="$(date +%s)"
    [ "$now" -ge "$deadline" ] && return 1
    sleep 0.1
  done
}

# gaia_loop_unlock <file>: release the lock taken by gaia_loop_lock.
gaia_loop_unlock() {
  gaia_exclusive_lock_release "${1-}.lock"
}

# gaia_loop_branch_checkout <directory> <B>: the folder of the checkout, main
# or linked worktree, that holds branch key B in the directory's repository.
# rc 1 when none does, or the folder is gone.
gaia_loop_branch_checkout() {
  local directory="${1-}" branch_key="${2-}" line folder=""
  while IFS= read -r line; do
    case "$line" in
      'worktree '*) folder="${line#worktree }" ;;
      'branch refs/heads/'*)
        if [ "$(gaia_branch_normalize "${line#branch refs/heads/}")" = "$branch_key" ] && [ -d "$folder" ]; then
          printf '%s\n' "$folder"
          return 0
        fi
        ;;
    esac
  done < <(_gaia_loop_git -C "$directory" worktree list --porcelain 2>/dev/null)
  return 1
}

# _gaia_loop_expand_numbers <list>: prints the finding numbers of a list of
# numbers and ranges, comma-separated. rc 1 on a reversed range or a number
# named twice. The caller's pattern has already checked the shape.
_gaia_loop_expand_numbers() {
  local remaining="${1-}," part number last expanded=","
  while [ -n "$remaining" ]; do
    part="${remaining%%,*}"
    remaining="${remaining#*,}"
    number="${part%-*}"
    last="${part#*-}"
    [ "$number" -le "$last" ] || return 1
    while [ "$number" -le "$last" ]; do
      case "$expanded" in *",$number,"*) return 1 ;; esac
      expanded="$expanded$number,"
      number=$((number + 1))
    done
  done
  expanded="${expanded#,}"
  printf '%s\n' "${expanded%,}"
}

# gaia_loop_parse_line <text>: prints `accept-park <pr> <numbers> <reason>`,
# `malformed` or `none`. The whole prompt, trimmed of spaces, tabs, CR and LF,
# must be the line `audit-accept <pr> <n>: <reason>`, which accepts findings
# of the audit's last park on that PR; its reason is one line. `<n>` is one
# number, a list (`1,3,5`), a range (`1-8`) or a mix, without spaces, and
# <numbers> is that expanded to a comma-separated list. A line inside
# longer text mentions the keyword and is `malformed`, so pasted text never
# accepts. Builtins only.
gaia_loop_parse_line() {
  local LC_ALL=C text="${1-}" whitespace=$' \t\r\n' edge pr reason numbers
  edge="${text%%[!"$whitespace"]*}"
  text="${text#"$edge"}"
  edge="${text##*[!"$whitespace"]}"
  text="${text%"$edge"}"
  if [[ "$text" =~ ^audit-accept\ ([1-9][0-9]{0,8})\ ([1-9][0-9]?(-[1-9][0-9]?)?(,[1-9][0-9]?(-[1-9][0-9]?)?)*):\ *([^$'\n\r']+)$ ]]; then
    pr="${BASH_REMATCH[1]}"
    reason="${BASH_REMATCH[6]}"
    if numbers="$(_gaia_loop_expand_numbers "${BASH_REMATCH[2]}")"; then
      printf 'accept-park %s %s %s\n' "$pr" "$numbers" "$reason"
      return 0
    fi
  fi
  case "$text" in
    *audit-accept*) printf 'malformed\n' ;;
    *) printf 'none\n' ;;
  esac
}

# gaia_loop_session_is_interactive <transcript_path> [entrypoints]: rc 0 only
# when CLAUDE_CODE_ENTRYPOINT is one of `entrypoints` (space-separated,
# default `cli`), the transcript exists, and every record carrying
# `entrypoint` holds one of them. Every other rc
# is a refusal. rc 2 narrows one for the message: the environment says `cli`
# but no record says so yet, the shape of a session's first prompt, when
# UserPromptSubmit can fire before Claude Code writes a record carrying
# `entrypoint`. The environment alone does not admit it: the record is the
# check's second witness.
gaia_loop_session_is_interactive() {
  local transcript="${1-}" entrypoints="${2:-cli}" entry=""
  case " $entrypoints " in
    *" ${CLAUDE_CODE_ENTRYPOINT:-unset} "*) ;;
    *) return 1 ;;
  esac
  [ -n "$transcript" ] || return 1
  [ -e "$transcript" ] || return 2
  [ -f "$transcript" ] || return 1
  entry="$(jq -r -n --arg allowed "$entrypoints" '($allowed | split(" ")) as $allowed
    | [inputs | select(type == "object" and has("entrypoint")) | .entrypoint]
    | if length == 0 then "none" elif all(type == "string" and (. as $entry | $allowed | any(. == $entry))) then "allowed" else "other" end' <"$transcript" 2>/dev/null)" || entry=""
  case "$entry" in
    allowed) return 0 ;;
    none) return 2 ;;
    *) return 1 ;;
  esac
}
