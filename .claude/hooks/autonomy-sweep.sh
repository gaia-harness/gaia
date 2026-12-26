#!/usr/bin/env bash
# The autonomy sweep. The full header follows the switch-off fast exit below:
# bash reads a script as it runs it, so where that exit answers, a merge that
# conflicts in the header or anywhere after it cannot refuse a call while the
# switch is off. A tree that takes the resolver still parses the header.
set -uo pipefail
# A `git status` that refreshes the index takes index.lock, which another
# session's sweep would read as a git operation in progress.
export GIT_OPTIONAL_LOCKS=0

_sweep_directory="${BASH_SOURCE[0]%/*}"
[ "$_sweep_directory" != "${BASH_SOURCE[0]}" ] || _sweep_directory=.

# operation_in_progress <tree> [git directory]: rc 0 when a merge, rebase,
# cherry-pick or revert is in progress there: one of their heads sits in the
# tree's own git directory. At most one fork, where verifying each head would
# take four.
operation_in_progress() {
  local directory=${2-} head
  [ -n "$directory" ] || directory=$(git -C "$1" rev-parse --absolute-git-dir 2>/dev/null) || return 1
  for head in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
    [ ! -e "$directory/$head" ] || return 0
  done
  return 1
}

# on_base <tree> <base> <ours> <theirs>: set ON_BASE to two throwaway commits
# holding ours' and theirs' trees whose only common ancestor holds base's tree,
# so merge-tree merges from that base. Its --merge-base flag needs git 2.40, and
# Apple ships 2.39.
ON_BASE=()
on_base() {
  local base ours theirs
  base=$(synthetic_commit "$1" "$2") || return 1
  ours=$(synthetic_commit "$1" "$3" -p "$base") || return 1
  theirs=$(synthetic_commit "$1" "$4" -p "$base") || return 1
  ON_BASE=("$ours" "$theirs")
}
# synthetic_commit <tree> <revision> [-p <parent>]: the identity is set here so
# a checkout with none configured can still be judged.
synthetic_commit() {
  local tree=$1 revision=$2
  shift 2
  GIT_AUTHOR_NAME=gaia GIT_AUTHOR_EMAIL=gaia@localhost GIT_COMMITTER_NAME=gaia GIT_COMMITTER_EMAIL=gaia@localhost \
    git -C "$tree" commit-tree --no-gpg-sign -m base "$@" "$revision^{tree}"
}

# operation_result <tree>: set OPERATION_SOURCE and OPERATION_TREE to the
# commit the operation in progress brings in and the tree it merges to.
OPERATION_SOURCE=''
OPERATION_TREE=''
operation_result() {
  local reference output status=0
  local -a arguments=()
  for reference in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD REBASE_HEAD; do
    OPERATION_SOURCE=$(git -C "$1" rev-parse -q --verify "$reference" 2>/dev/null) && break
  done
  case "$reference" in
    MERGE_HEAD) arguments=(HEAD "$OPERATION_SOURCE") ;;
    REVERT_HEAD)
      on_base "$1" "$OPERATION_SOURCE" HEAD "$OPERATION_SOURCE^" || return 1
      arguments=(${ON_BASE[@]+"${ON_BASE[@]}"})
      ;;
    *)
      on_base "$1" "$OPERATION_SOURCE^" HEAD "$OPERATION_SOURCE" || return 1
      arguments=(${ON_BASE[@]+"${ON_BASE[@]}"})
      ;;
  esac
  output=$(git -C "$1" merge-tree --write-tree --no-messages ${arguments[@]+"${arguments[@]}"}) || status=$?
  [ "$status" -le 1 ] || return 1
  OPERATION_TREE=${output%%$'\n'*}
  [ -n "$OPERATION_TREE" ]
}

# commit_check: rc 1, naming the paths, when Claude is committing a protected
# change under a live switch that no operation in progress brought in. A human's
# own terminal carries no CLAUDECODE and is never refused.
commit_check() {
  local root globs line path refused='' operation=false
  local -a specs=()
  [ -n "${CLAUDECODE-}" ] || return 0
  # shellcheck source=/dev/null
  if ! . "$_sweep_directory/../../.gaia/scripts/autonomy-lib.sh" 2>/dev/null ||
    ! type autonomy_protected_globs >/dev/null 2>&1; then
    printf 'BLOCKED: autonomy-lib.sh cannot be loaded, so this commit cannot be checked. Restore it.\n' >&2
    return 1
  fi
  if ! root=$(git rev-parse --show-toplevel); then
    printf 'BLOCKED: the checkout cannot be resolved, so this commit cannot be checked.\n' >&2
    return 1
  fi
  autonomy_active "$root" || return 0
  if ! globs=$(autonomy_protected_globs "$root"); then
    printf 'BLOCKED: unattended run: the protected set cannot be read, so this commit cannot be checked.\n' >&2
    return 1
  fi
  gaia_safe_read_lines "$globs"
  for line in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    [ -z "$line" ] || specs+=(":(glob)$line")
  done
  if [ "${#specs[@]}" -eq 0 ]; then
    printf 'BLOCKED: unattended run: the protected set is empty, so this commit cannot be checked.\n' >&2
    return 1
  fi
  if operation_in_progress "$root"; then
    if ! operation_result "$root"; then
      printf 'BLOCKED: unattended run: the result of the merge, rebase, cherry-pick or revert in progress cannot be computed, so this commit cannot be checked.\n' >&2
      return 1
    fi
    operation=true
  fi
  while IFS= read -r -d '' path; do
    [ "$operation" != true ] ||
      ! git -C "$root" diff --cached --quiet "$OPERATION_TREE" -- ":(literal)$path" 2>/dev/null ||
      continue
    refused="$refused $path"
  done < <(git -C "$root" diff --cached --name-only -z --no-renames -- ${specs[@]+"${specs[@]}"})
  [ -n "$refused" ] || return 0
  printf 'BLOCKED: unattended run (the autonomy switch is live): this commit changes protected files, which only a human does:%s\nLeave them out of the commit. If the job needs them, the main session parks the run; a sub-agent stops and reports to the agent that started it.\n' "$refused" >&2
  return 1
}

if [ "${1-}" = --commit-check ]; then
  commit_check
  exit
fi

# Switch-off fast exit: no library, and the payload is only drained. A hook that
# exits with a payload larger than the pipe buffer unread gives Claude Code an
# EPIPE, which the registration's onFailure "block" may turn into a refused
# call. Every tool call pays this, so it is the hook's whole cost while the
# switch is off. The tree is the one holding this script. Its own .gaia/local
# answers only when it is a symlink, as a linked worktree's link to the main
# checkout's is (a dangling one does not), or the tree is the main checkout
# (`.git` a directory); any other tree takes the resolver below.
_sweep_root="$_sweep_directory/../.."
_sweep_switch="$_sweep_root/.gaia/local/protected/autonomy.json"

# switch_cannot_be_live <file>: rc 0 when its bytes cannot read as a live
# switch (autonomy-lib.sh reads them properly). A backslash could spell a key,
# a second expires_at could be the one jq keeps, and with jq missing a present
# file refuses, so none of them counts. expires_at is ISO-8601 UTC, so its
# digits compare as one number; `date` forks only for a file that may be live.
# The same check sits in autonomy-gate.sh and autonomy-session-start.sh: a
# shared file would be a library load on every call.
switch_cannot_be_live() {
  local content='' live='"enabled"[[:space:]]*:[[:space:]]*true'
  local expiry='"expires_at"[[:space:]]*:[[:space:]]*"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)"'
  command -v jq >/dev/null 2>&1 || return 1
  IFS= read -r -d '' content 2>/dev/null <"$1" || true
  [[ "$content" != *\\* ]] || return 1
  [[ "$content" =~ $live ]] || return 0
  [[ "$content" =~ $expiry && "${content#*expires_at}" != *expires_at* ]] || return 1
  expiry=${BASH_REMATCH[1]//[!0-9]/}
  [ "$expiry" -le "$(date -u +%Y%m%d%H%M%S)" ]
}

# switch_off_by_jq: exit 0 unless jq (present wherever this is called) reads
# the switch file that answered as live, so a library that will not load
# cannot hold a run whose switch expired. What jq reads as off here
# autonomy-lib.sh reads as off too.
switch_off_by_jq() {
  jq -e '.enabled == true and ((.expires_at | strings | fromdateiso8601?) // 0) > now' "$_sweep_switch" >/dev/null 2>&1 || exit 0
}

switch_off_exit() {
  cat >/dev/null 2>&1
  exit 0
}

_sweep_trusted=false
# -d follows the link, so a dangling one is not trusted.
if [ -d "$_sweep_root/.gaia/local" ] && { [ -L "$_sweep_root/.gaia/local" ] || [ -d "$_sweep_root/.git" ]; }; then
  _sweep_trusted=true
  [ -e "$_sweep_switch" ] || switch_off_exit
  ! switch_cannot_be_live "$_sweep_switch" || switch_off_exit
fi

# The autonomy sweep: while the autonomy switch is live, judge what a call did
# to the protected set (.gaia/autonomy-protected-paths.json) on disk, never how
# a command is spelled. It runs on PreToolUse for every tool, PostToolUse and
# PostToolUseFailure for Bash, Stop, SubagentStop, SessionStart and
# ConfigChange. With the switch off it drains its payload unparsed and exits;
# only a tree whose own .gaia/local does not answer loads main-root-lib.sh
# first, and refuses every call but a read and the bare abort when that
# library will not load or the main checkout will not resolve.
# .githooks/pre-commit runs it with --commit-check, which refuses Claude's
# commit of a protected change while the switch is live, so one call cannot
# make such a commit through that hook and push it before any sweep sees it. A
# commit git makes without it (by `git revert`, `git cherry-pick`, `git am` or a
# clean `git merge`) is judged only by the next sweep, which can come after a
# push made in the same call.
#
# EPOCH AND BASELINE. One (expires_at, may_merge) pair of a live switch file
# is one epoch (epoch_locate); no other field is part of it. The first
# call of an epoch records, for every tree `git worktree list` names, its HEAD,
# the time, and the content and mode of every protected path that is dirty,
# untracked or gitignored there, each stored in the object database, under
# <main>/.gaia/local/protected/autonomy-baseline/<epoch>/. A tree first seen
# later is recorded with nothing dirty, at the last commit before any made
# since the epoch began. The human's uncommitted
# protected work is therefore trusted content, never a violation. A build that
# reaches its time bound keeps what it recorded, parks, and a later call records
# the rest.
#
# The epoch directory's files are also held in a git tree under
# refs/gaia/autonomy-epoch/, so a removed or rewritten baseline is an error,
# never a fresh start.
#
# EXPLAINED. A changed protected path is explained when its content and mode
# equal the baseline's, or equal the current HEAD's where that differs from the
# baseline HEAD's, and every commit between
# the baseline HEAD and the current HEAD that touches it is reachable from a
# remote default branch or a ref that existed at the epoch's start, or is
# patch-identical to a commit reachable from the baseline HEAD or a ref that
# existed at the epoch's start but not from a remote default branch, or is a
# merge whose path equals the clean merge of its two parents, or holds what
# replaying such a commit onto its parent gives without conflict.
# That covers a merge or pull of main, a checkout, a rebase and a fast-forward;
# an amended or new commit is not one. Explaining commits never drop the
# human's recorded edit: where they change a path the baseline holds dirty, the
# trusted content is the edit merged onto HEAD's or, where the two do not
# merge, the edit itself, which a restore names in its refusal. While a merge,
# rebase, cherry-pick or revert is in progress, a path equal to the operation's result is explained
# the same way, whether or not the operation stopped on a protected path,
# unless a commit to that path is unexplained. An operation whose result git
# cannot compute (a pick or revert of a root commit) explains nothing.
# `git merge --squash` leaves no operation in progress, so it is not.
# A commit that fails this is recorded under refs/gaia/autonomy-held/, and
# autonomy-park.sh does not push a branch that carries one.
#
# ON A VIOLATION the current content is saved with `git hash-object -w`; it and
# any staged blob the restore unstages (already in the object database) are
# named under refs/gaia/autonomy-saved/<epoch>/ like the baseline's stored
# copies (a new epoch removes those names) and under
# refs/gaia/autonomy-restored/, which only a human removes, so gc never prunes
# what a refusal said can be reapplied; the
# trusted content is restored on disk and in the index (a created file removed,
# a deleted one brought back, the mode reset), the decision log records it, and
# the tree's pending-park marker is written; when it cannot be written the hook
# stops the session with `continue: false`. While that marker stands,
# PreToolUse refuses every call but Read, Grep, Glob and the park command;
# autonomy-park.sh removes it. PostToolUse cannot stop Claude (its block is
# feedback only), so that hold is what stops the run. A protected path left
# conflicted by a merge, rebase, cherry-pick or revert in progress parks
# without a restore, so the operation can still be aborted; one that stands
# on disk and in the index as the baseline recorded it does not park. The other
# protected paths are still checked. A change seen while git holds the index
# lock or moves HEAD is read again before anything is restored.
#
# WHO IS TOLD WHAT. Apart from the park command, what is refused, restored or
# held is the same whoever made the call; only the text differs. The main thread
# is given the park command. A sub-agent (lib/payload-agent.sh) is told to stop
# and report to the agent that started it, since a park ends the whole run, and
# its own park command is refused: before any sweep, with no restore, hold or
# marker. The hold is on the tree the sub-agent worked in and outlives it. In
# the main session's own tree, its next call but a read is still refused with
# the park command, whatever it does with the report. In a separate worktree,
# only that worktree is held, until this epoch ends, and nothing makes the main
# session act on the report. It is told to park its own tree, never that
# worktree: a park is saved under the parked tree's branch, and a sub-agent's is
# usually one /gaia-next does not look at. Text that only holds the park
# command (a quoted word, a comment, a heredoc no shell reads) is not a park,
# except where lib/simple-commands.sh still reads it as commands.
# Not seen: a park run by another script; one whose script path or options are
# in a variable, set in the same command included
# (`P=.gaia/scripts/autonomy-park.sh; bash "$P" --reason question`); one that a
# launcher runs (`timeout`, `env`) or that follows `--rcfile <file>`; and what
# lib/simple-commands.sh lists under NOT SEEN.
#
# WHICH TREES. The session's own tree (the payload cwd's) on every event, or
# the tree holding this hook when the cwd is in another repository. A
# worktree session's PreToolUse also sweeps the main checkout: Claude Code
# reports nothing that names a Bash write into another tree, so a write into
# the main checkout during a call is caught at the next call's PreToolUse, as
# a background writer's is. Its Stop and SubagentStop sweep the main checkout
# too, since a write in the last call has no next one. So a human who edits a
# protected file in the main checkout during an epoch parks the next worktree
# session to make a call or stop (the others find main restored and go on), and
# the edit is restored (its content kept as a blob). A sibling worktree is swept
# when a session works in it. .gaia/local/protected/ is never swept: hooks write
# there during a run, and block-audit-loop-write.sh owns it. Nor is an
# untracked editor or OS artifact (unswept names them), or an untracked file in
# a .claude/skills/react-doctor/ folder: it is per-machine
# and gitignored, and install-react-doctor.sh --refresh rewrites it. A tracked
# file there is swept.
#
# FAIL CLOSED. Any git failure, an unreadable tree or baseline, an unloadable
# library or a lock not taken in time refuses the call and parks: an error is
# never read as clean. With the switch file present and jq missing, every call
# but a read is refused. A crashed or timed-out run is refused by the
# PreToolUse registration's onFailure "block". One write passes unchecked: when
# a library the sweep needs will not load or the main checkout cannot be
# resolved, the bare abort of a git operation, which is how a conflict in that
# library is backed out.
#
# HONEST LIMITS. A protected file changed by a Bash call exists, changed, for
# the rest of that call (accepted). A settings rewrite reaches the hook
# registrations about a second after the write; ConfigChange blocks it, but the
# next call may still run on the old hooks. The command text is read only for
# the bare abort (FAIL CLOSED) and the park command: to allow the main thread's,
# only when it is the bare command (plain_arguments: nothing chained,
# substituted or redirected bar 2>&1), its effects swept like any call's, and to
# refuse a sub-agent's (runs_a_park). A conflict above the fast exit is a syntax
# error on every call.
#
# Bash 3.2 compatible.

payload=$(cat)

# The fields below are read without jq, for the two paths that cannot use it.
# Claude Code writes the event and tool name before tool_input, so the first
# match is the real key.
_sweep_event=''
_sweep_tool=''
_sweep_pattern='"hook_event_name": ?"([A-Za-z]+)"'
[[ "$payload" =~ $_sweep_pattern ]] && _sweep_event=${BASH_REMATCH[1]}
_sweep_pattern='"tool_name": ?"([A-Za-z_]+)"'
[[ "$payload" =~ $_sweep_pattern ]] && _sweep_tool=${BASH_REMATCH[1]}

# read_only_tool: rc 0 for a tool that changes nothing on disk.
read_only_tool() {
  case "$_sweep_tool" in Read | Grep | Glob) return 0 ;; esac
  return 1
}

# refuse_plain <reason>: refuse without jq. PreToolUse, PostToolUse,
# PostToolUseFailure and ConfigChange take exit 2 with the reason on stderr;
# Stop and SubagentStop exit 0 so a refusal can never loop the stop;
# SessionStart puts the reason in Claude's context.
refuse_plain() {
  case "$_sweep_event" in
    Stop | SubagentStop) exit 0 ;;
    SessionStart)
      printf 'Unattended run: %s\n' "$1"
      exit 0
      ;;
  esac
  printf 'BLOCKED: unattended run (the autonomy switch is live): %s\n' "$1" >&2
  exit 2
}

_sweep_scripts="$_sweep_directory/../../.gaia/scripts"

# abort_call: rc 0 when the payload's command is exactly the abort of a git
# operation, the way out of a conflict in a library the sweep needs.
abort_call() {
  local command
  command -v jq >/dev/null 2>&1 || return 1
  command=$(jq -r '.tool_input.command // "" | strings' <<<"$payload" 2>/dev/null) || return 1
  case "$command" in
    'git merge --abort' | 'git rebase --abort' | 'git cherry-pick --abort' | 'git revert --abort') return 0 ;;
  esac
  return 1
}

# unresolved_checkout: the switch cannot be looked for. A tree that is no git
# checkout holds no run; in one, a call that can write is refused.
unresolved_checkout() {
  [ -e "$_sweep_root/.git" ] || exit 0
  read_only_tool && exit 0
  abort_call && exit 0
  refuse_plain "the main checkout cannot be resolved, so the autonomy switch and the protected set cannot be checked. Repair the checkout."
}

# Any other tree finds the switch through the main checkout, whatever its own
# .gaia/local holds: autonomy-lib.sh reads the main checkout's.
if [ "$_sweep_trusted" != true ]; then
  # shellcheck source=/dev/null
  . "$_sweep_scripts/main-root-lib.sh" 2>/dev/null || unresolved_checkout
  _sweep_main=$(gaia_resolve_main_root "$_sweep_root" 2>/dev/null) || unresolved_checkout
  [ -n "$_sweep_main" ] && [ -e "$_sweep_main/.gaia/local/protected/autonomy.json" ] || exit 0
  _sweep_switch="$_sweep_main/.gaia/local/protected/autonomy.json"
  ! switch_cannot_be_live "$_sweep_switch" || exit 0
fi

# With jq missing, a read passes and every other call is refused through
# refuse_plain. No park is offered: this hook refuses the park call and
# autonomy-park.sh needs jq.
if ! command -v jq >/dev/null 2>&1; then
  read_only_tool && exit 0
  refuse_plain "jq is not on PATH, so the protected set cannot be checked and the run cannot be parked. Do not park or retry: leave this step undone, say in your final message that jq must be installed or a human must remove the switch file, and stop."
fi
# The main thread's park command is recognised by its text to let it through;
# what it does is swept like any other call.
_sweep_tree_physical=$(cd -P -- "$_sweep_directory/../.." 2>/dev/null && pwd -P) || _sweep_tree_physical=''
_sweep_park_path="$_sweep_tree_physical/.gaia/scripts/autonomy-park.sh"
PARK_SCRIPT="bash $(printf '%q' "$_sweep_park_path")"

# plain_arguments <text>: rc 0 when the text is only words to one command: no
# unquoted separator, redirect (bar 2>&1), comment or newline, and no
# substitution outside single quotes.
plain_arguments() {
  local text=$1 quote='' character previous=' ' index=0
  # What a `$` before it would expand: $(, ${ or $[.
  local opener='^[[({]'
  while [ "$index" -lt "${#text}" ]; do
    character=${text:index:1}
    index=$((index + 1))
    case "$quote" in
      "'") [ "$character" != "'" ] || quote='' ;;
      ansi)
        case "$character" in
          "'") quote='' ;;
          "\\") index=$((index + 1)) ;;
        esac
        ;;
      '"')
        case "$character" in
          '"') quote='' ;;
          "\\") index=$((index + 1)) ;;
          '`') return 1 ;;
          '$') [[ ! "${text:index}" =~ $opener ]] || return 1 ;;
        esac
        ;;
      *)
        case "$character" in
          "'" | '"') quote=$character ;;
          "\\") index=$((index + 1)) ;;
          '$')
            [[ ! "${text:index}" =~ $opener ]] || return 1
            if [ "${text:index:1}" = "'" ]; then
              quote=ansi
              index=$((index + 1))
            fi
            ;;
          '#') case "$previous" in ' ' | $'\t') return 1 ;; esac ;;
          2) [ "${text:index-1:4}" != '2>&1' ] || index=$((index + 3)) ;;
          ';' | '&' | '|' | '<' | '>' | '(' | ')' | '`' | $'\n') return 1 ;;
        esac
        ;;
    esac
    previous=$character
  done
  [ -z "$quote" ]
}

# park_command_is <command>: rc 0 when the command is `bash <park script> ...`
# and nothing more, the script word read with its quotes and backslashes
# removed, nothing run. `%q` prints a non-ASCII path as $'...' in the C locale,
# so that quoting is decoded too: octal bytes, \' and \\ only.
park_command_is() {
  case "$1" in 'bash '*) ;; *) return 1 ;; esac
  local rest=${1#bash } word='' quote='' character index=0 byte
  while [ "$index" -lt "${#rest}" ] && [ "${#word}" -le "${#_sweep_park_path}" ]; do
    character=${rest:index:1}
    index=$((index + 1))
    if [ "$quote" = ansi ]; then
      case "$character" in
        "'") quote='' ;;
        "\\")
          case "${rest:index:3}" in
            [0-7][0-7][0-7])
              # shellcheck disable=SC2059 # three octal digits, checked above
              printf -v byte "\\${rest:index:3}"
              word="$word$byte"
              index=$((index + 3))
              ;;
            "'"* | "\\"*)
              word="$word${rest:index:1}"
              index=$((index + 1))
              ;;
            *) return 1 ;;
          esac
          ;;
        *) word="$word$character" ;;
      esac
      continue
    fi
    if [ -z "$quote" ] && [ "$character${rest:index:1}" = "\$'" ]; then
      quote=ansi
      index=$((index + 1))
      continue
    fi
    case "$quote$character" in
      ' ') break ;;
      "'" | '"') quote=$character ;;
      "''" | '""') quote='' ;;
      "\\" | "\"\\")
        word="$word${rest:index:1}"
        index=$((index + 1))
        ;;
      *) word="$word$character" ;;
    esac
  done
  [ "$word" = "$_sweep_park_path" ] && plain_arguments "${rest:index}"
}

# from_subagent: rc 0 when a sub-agent made this call. With the library gone the
# caller reads as the main thread.
from_subagent() {
  # shellcheck source=lib/payload-agent.sh
  [ -f "$_sweep_directory/lib/payload-agent.sh" ] && . "$_sweep_directory/lib/payload-agent.sh" 2>/dev/null
  type gaia_payload_from_subagent >/dev/null 2>&1 && gaia_payload_from_subagent "$payload"
}

# park_script <script word> <next word>: the words_run_guarded_script matcher for
# the park script. A park always starts with one of the script's own options.
# shellcheck disable=SC2329 # called by name
park_script() {
  case "$1" in autonomy-park.sh | */autonomy-park.sh) ;; *) return 1 ;; esac
  case "${2-}" in --reason | --pr | --detail | --root | --no-comment | --body-file | --unpushed-branch) return 0 ;; esac
  return 1
}

# runs_a_park <command>: rc 0 when a command the text runs is a script named
# autonomy-park.sh with a park's option, or when the text names one and cannot
# be read. Wider than park_command_is, which lets a call through a hold: this
# one only refuses.
runs_a_park() {
  local commands command index
  local -a words
  park_command_is "$1" && return 0
  case "$1" in *autonomy-park.sh*) ;; *) return 1 ;; esac
  # shellcheck source=lib/audit-loop-write-scan.sh
  [ -f "$_sweep_directory/lib/audit-loop-write-scan.sh" ] && . "$_sweep_directory/lib/audit-loop-write-scan.sh" 2>/dev/null
  # shellcheck source=lib/simple-commands.sh
  [ -f "$_sweep_directory/lib/simple-commands.sh" ] && . "$_sweep_directory/lib/simple-commands.sh" 2>/dev/null
  type words_run_guarded_script >/dev/null 2>&1 && type gaia_simple_commands_naming >/dev/null 2>&1 || return 1
  commands=$(gaia_simple_commands_naming "$1" autonomy-park.sh) || return 0
  while IFS= read -r command; do
    IFS=$'\037' read -r -a words <<<"$command"
    # A word from a substitution or a variable (`$(command -v bash)`, `$SHELL`)
    # is taken for a shell, except a path to the script (`$ROOT/...`).
    for index in "${!words[@]}"; do
      case "${words[index]}" in
        */autonomy-park.sh) ;;
        _ | '$'*) words[index]=bash ;;
      esac
    done
    words_run_guarded_script park_script && return 0
  done <<<"$commands"
  return 1
}

# park_call: rc 0 when the payload's command is the main thread's park command.
park_call() {
  local command
  command=$(jq -r '.tool_input.command // "" | strings' <<<"$payload" 2>/dev/null) || return 1
  park_command_is "$command" && ! from_subagent
}

# park_or_report <park sentence>: print what a refusal tells its caller to do.
park_or_report() {
  if from_subagent; then printf '%s' "$GAIA_SUBAGENT_REPORT"; else printf '%s' "$1"; fi
}

# load <file> <function>: source a library; when it will not load under a
# switch jq reads as live, let a read, the main thread's park command and the
# bare abort through and refuse everything else.
load() {
  # shellcheck source=/dev/null
  [ -f "$1" ] && . "$1" 2>/dev/null
  type "$2" >/dev/null 2>&1 && return 0
  switch_off_by_jq
  read_only_tool && exit 0
  park_call && exit 0
  abort_call && exit 0
  refuse_plain "the autonomy sweep cannot load ${1##*/}, so the protected set cannot be checked. $(park_or_report "Park this run with $PARK_SCRIPT --reason question --detail '<what needs a human>', then stop.")"
}

load "$_sweep_directory/lib/jq-availability.sh" gaia_require_jq
gaia_require_jq 'the protected set while the autonomy switch file is present (every call but a read is refused until jq is installed or a human removes the switch file)' "$payload" tool_input
load "$_sweep_directory/lib/hook-payload.sh" gaia_hook_payload_read
load "$_sweep_scripts/autonomy-lib.sh" autonomy_pending_park_file
load "$_sweep_scripts/exclusive-lock-lib.sh" gaia_exclusive_lock_take

gaia_hook_payload_read_or_refuse "$payload" 'the autonomy sweep'
cwd="$GAIA_HOOK_CWD"
case "$cwd" in /*) ;; *) cwd=$PWD ;; esac

# The session tree's root, git directory and HEAD in one call; an unborn HEAD
# reads the first two alone.
OWN_HEAD=''
OWN_GIT_DIRECTORY=''
if tree_root=$(git -C "$cwd" rev-parse --show-toplevel --absolute-git-dir HEAD 2>/dev/null) ||
  tree_root=$(git -C "$cwd" rev-parse --show-toplevel --absolute-git-dir 2>/dev/null); then
  case "$tree_root" in *$'\n'*$'\n'*) OWN_HEAD=${tree_root##*$'\n'} ;; esac
  OWN_GIT_DIRECTORY=${tree_root#*$'\n'}
  OWN_GIT_DIRECTORY=${OWN_GIT_DIRECTORY%%$'\n'*}
  tree_root=${tree_root%%$'\n'*}
else
  tree_root=''
fi
[ -n "$tree_root" ] || tree_root=$_sweep_tree_physical
tree_root=$(cd -P -- "$tree_root" 2>/dev/null && pwd -P) || tree_root=$cwd

# One resolution of the main checkout, kept for every read below: each of them
# is asked about the tree root, which the library remembers.
main_root=''
if _autonomy_main_root "$tree_root"; then
  main_root=$(cd -P -- "$AUTONOMY_MAIN_ROOT" 2>/dev/null && pwd -P) || main_root=''
fi

# A cwd in another repository (a clone inside the project, an added directory)
# names a checkout this hook's switch does not cover: sweep the hook's own tree.
if [ -n "$_sweep_tree_physical" ] && [ "$tree_root" != "$_sweep_tree_physical" ] &&
  _autonomy_main_root "$_sweep_tree_physical"; then
  hook_main=$(cd -P -- "$AUTONOMY_MAIN_ROOT" 2>/dev/null && pwd -P) || hook_main=''
  if [ -n "$hook_main" ] && [ "$hook_main" != "$main_root" ]; then
    tree_root=$_sweep_tree_physical
    main_root=$hook_main
    OWN_HEAD=''
    OWN_GIT_DIRECTORY=''
  fi
fi

if [ -z "$main_root" ]; then
  read_only_tool && exit 0
  park_call && exit 0
  abort_call && exit 0
  refuse_plain "the main checkout cannot be resolved while the switch file is present, so the protected set cannot be checked. $(park_or_report "Park this run with $PARK_SCRIPT --reason question --detail '<what needs a human>', then stop.")"
fi
autonomy_active "$tree_root" || exit 0

PARK_COMMAND="$PARK_SCRIPT --reason question --detail '<one line: what needs a human, and the command and step to resume from>' --root $(printf '%q' "$tree_root")"
PARK_INSTRUCTION="Park this run: $PARK_COMMAND (add --pr <n> when the branch has a pull request), then stop. If it reports that a park is already pending, end this task and say in your final message what needs a human. While the tree is held, every call but Read, Grep, Glob and the park command is refused."

HOLD_FAILED=false

# next_step: print PARK_INSTRUCTION, or what a sub-agent does instead. Called
# after the hold is written or has failed.
next_step() {
  local state
  if from_subagent; then
    if [ "$HOLD_FAILED" = true ]; then
      state="the hold on the tree $tree_root could not be written, so a later call there may run: the main session acts on this before any other call, and a human makes ${main_root}/.gaia/local writable"
    else
      state="the tree $tree_root is held: every call there but Read, Grep and Glob is refused"
    fi
    printf '%s Say in the report that %s. A main session that works in that tree parks it. A main session that works in another tree parks its own tree, naming that tree and the change in --detail, when the job cannot finish without the change; otherwise it finishes and names the skipped change in its final summary to the user.' \
      "$GAIA_SUBAGENT_REPORT" "$state"
  else
    printf '%s' "$PARK_INSTRUCTION"
  fi
}

# respond <reason>: the refusal in the form the event takes. With no marker to
# hold the run, `continue: false` ends it instead.
respond() {
  local reason="Unattended run (the autonomy switch is live): $1" shape
  # shellcheck disable=SC2016 # $reason is a jq variable
  case "$GAIA_HOOK_EVENT" in
    PreToolUse) shape='{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}}' ;;
    SessionStart) shape='{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $reason}}' ;;
    *) shape='{decision: "block", reason: $reason}' ;;
  esac
  jq -n --arg reason "$reason" --argjson unheld "$HOLD_FAILED" \
    "$shape + (if \$unheld then {continue: false, stopReason: \$reason} else {} end)"
  exit 0
}

pending_file=$(autonomy_pending_park_file "$tree_root" 2>/dev/null) || pending_file=''

# What the marker records of the restores and conflicts found, so every later
# refusal can repeat the saved blobs and their reapply commands.
HELD_DETAIL=''
recorded_detail() {
  [ -n "$pending_file" ] && [ -e "$pending_file" ] || return 0
  jq -r '.detail // ""' "$pending_file" 2>/dev/null || return 0
}

# hold: write the tree's pending-park marker; the refusal goes out whether or
# not it lands.
hold() {
  local recorded
  HELD_DETAIL="${VIOLATIONS-}${CONFLICTED-}"
  recorded=$(recorded_detail)
  case "$HELD_DETAIL" in *"$recorded"*) ;; *) HELD_DETAIL="$recorded$HELD_DETAIL" ;; esac
  [ -n "$pending_file" ] &&
    mkdir -p "${pending_file%/*}" 2>/dev/null &&
    jq -nc --arg reason "$1" --arg epoch "$EPOCH_NAME" --arg detail "$HELD_DETAIL" '{time: (now | floor | todate), reason: $reason, epoch: $epoch, detail: $detail}' 2>/dev/null >"$pending_file" ||
    HOLD_FAILED=true
  return 0
}

# describe_held: set HELD_TEXT to what a hold refusal says was found.
HELD_TEXT=' '
describe_held() {
  local detail=$HELD_DETAIL
  [ -n "$detail" ] || detail=$(recorded_detail)
  HELD_TEXT=' '
  [ -z "$detail" ] || HELD_TEXT=" Found earlier in this hold:$detail"$'\n'
}

# drop_stale_hold: a marker another epoch wrote holds nothing in this one.
drop_stale_hold() {
  local recorded
  [ -n "$pending_file" ] && [ -e "$pending_file" ] && [ -n "$EPOCH_NAME" ] || return 0
  recorded=$(jq -r '.epoch // ""' "$pending_file" 2>/dev/null) || return 0
  [ -z "$recorded" ] || [ "$recorded" = "$EPOCH_NAME" ] || rm -f "$pending_file"
  return 0
}

# unverified <reason>: hold the tree and refuse, claiming only what is true at
# this event.
unverified() {
  local outcome
  hold "unverified: $1"
  describe_held
  case "$GAIA_HOOK_EVENT" in
    PreToolUse) outcome=', so this call is refused.' ;;
    PostToolUse | PostToolUseFailure) outcome='. The call already ran, and a change it made to that set may stand unseen.' ;;
    ConfigChange) outcome=', so this settings change is refused.' ;;
    *) outcome='. A change to it may stand unseen.' ;;
  esac
  respond "the sweep cannot verify the protected set ($1)$outcome$HELD_TEXT$(next_step)"
}

# Ends every NUL-separated listing, so a git command that fails partway is
# told from one that listed everything.
SWEEP_LIST_END='GAIA-SWEEP-LIST-END'

# The expanded protected set is cached per epoch and per hook tree: expanding
# it reads two JSON files and the package registry, most of a sweep's cost.
# The data files are themselves protected, so the epoch's first reading stays
# the trusted one; the cache sits in the protected folder Claude cannot write.
SPECS=()
SPECS_CACHE=''
load_specs() {
  local globs line
  SPECS_CACHE="$EPOCH_DIRECTORY/specs-${_sweep_tree_physical//\//+}"
  if [ -f "$SPECS_CACHE" ]; then
    # baseline_file checks it against the anchor before anything relies on it.
    globs=$(<"$SPECS_CACHE")
  else
    ! anchored "${SPECS_CACHE##*/}" >/dev/null || return 1
    globs=$(autonomy_protected_globs "$_sweep_tree_physical" 2>/dev/null) || return 1
  fi
  gaia_safe_read_lines "$globs"
  for line in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    [ -n "$line" ] || continue
    case "/$line" in /.gaia/local/protected/*) continue ;; esac
    SPECS+=(":(glob)$line")
  done
  [ "${#SPECS[@]}" -gt 0 ]
}

# unswept <tree> <path>: rc 0 for a file of the per-machine, gitignored
# react-doctor skill, which install-react-doctor.sh --refresh rewrites, as the
# post-update cleanup asks Claude to, and for what an editor or the OS drops
# beside a file someone only opened. Callers ask only about files git does not
# track: a tracked one is swept. Matched here, not by an exclude pathspec: with
# one, `ls-files --others` lists every nested worktree directory.
unswept() {
  case "/$2" in */.claude/skills/react-doctor/*) return 0 ;; esac
  case "${2##*/}" in
    .DS_Store | .*.sw[a-p] | *'~' | '#'*'#') return 0 ;;
    # An Emacs lock is a dangling link; a file or a live link under that name
    # could still be read as a rule.
    '.#'*) [ -L "$1/$2" ] && [ ! -e "$1/$2" ] && return 0 ;;
  esac
  return 1
}

# specs_cache_write: keep the expanded set for the rest of the epoch.
specs_cache_write() {
  [ ! -f "$SPECS_CACHE" ] || return 0
  local line output=''
  for line in ${SPECS[@]+"${SPECS[@]}"}; do output="$output${line#:(glob)}"$'\n'; done
  lock_take || return 1
  if [ ! -f "$SPECS_CACHE" ]; then
    { printf '%s' "$output" >"$SPECS_CACHE.$$" && mv -f "$SPECS_CACHE.$$" "$SPECS_CACHE" &&
      anchor_add "$EPOCH_DIRECTORY" "${SPECS_CACHE##*/}"; } || { lock_release; return 1; }
  fi
  lock_release
}

# The anchor: a git tree of the epoch directory's files, named by one ref, out
# of reach of a write into .gaia/local/protected/.
ANCHOR=''
anchored() { git -C "$main_root" rev-parse -q --verify "$ANCHOR:$1" 2>/dev/null; }
# anchor_holds <file>...: rc 0 when each file matches its anchored blob. One
# lookup and one hash whatever the count: every sweep pays this. The names
# hold the tree's path, so they are looked up by name, never matched against
# ls-tree's listing, which C-quotes a name with a quote or a non-ASCII byte.
anchor_holds() {
  local anchored hashes file
  local -a names=()
  for file in "$@"; do names+=("$ANCHOR:${file##*/}"); done
  anchored=$(git -C "$main_root" rev-parse ${names[@]+"${names[@]}"} 2>/dev/null) || return 1
  hashes=$(git -C "$main_root" hash-object -- "$@") || return 1
  [ "$anchored" = "$hashes" ]
}
# anchor_add <directory> <name>...: add the files to the anchor tree.
anchor_add() {
  local directory="$1" name blob entries='' tree index=0
  local -a files=() blobs=()
  shift
  if git -C "$main_root" rev-parse -q --verify "$ANCHOR" >/dev/null 2>&1; then
    entries=$(git -C "$main_root" ls-tree "$ANCHOR") || return 1
    entries="$entries"$'\n'
  fi
  for name in "$@"; do files+=("$directory/$name"); done
  while IFS= read -r blob; do blobs+=("$blob"); done < <(git -C "$main_root" hash-object -w -- ${files[@]+"${files[@]}"})
  [ "${#blobs[@]}" -eq "$#" ] || return 1
  for name in "$@"; do
    entries="${entries}100644 blob ${blobs[index]}"$'\t'"$name"$'\n'
    index=$((index + 1))
  done
  tree=$(printf '%s' "$entries" | git -C "$main_root" mktree) || return 1
  git -C "$main_root" update-ref "$ANCHOR" "$tree"
}

LOCK=''
# lock_take: bounded wait for the baseline lock, reclaiming one whose owner
# process is gone. A wait past the bound is an error, never a skip.
lock_take() {
  local attempt=0 owner
  LOCK="$main_root/.gaia/local/protected/autonomy-baseline.lock"
  mkdir -p "${LOCK%/*}" 2>/dev/null || return 1
  while ! gaia_exclusive_lock_take "$LOCK"; do
    owner=$(cat "$LOCK/owner" 2>/dev/null) || owner=''
    if [[ "$owner" =~ ^[0-9]+$ ]] && ! kill -0 "$owner" 2>/dev/null; then
      gaia_exclusive_lock_release "$LOCK"
      continue
    fi
    attempt=$((attempt + 1))
    # Longer than a baseline build's bound, short of the 10 s hook timeout.
    [ "$attempt" -lt 75 ] || return 1
    sleep 0.1
  done
}
lock_release() { [ -z "$LOCK" ] || gaia_exclusive_lock_release "$LOCK"; }

# file_state <tree> <path> [-w]: print "<blob> <mode>" for the path on disk,
# "- -" when it is absent, "dir -" for a directory; -w stores the content.
file_state() {
  local file="$1/$2" blob
  if [ -L "$file" ]; then
    blob=$(printf '%s' "$(readlink "$file")" | git -C "$1" hash-object ${3:+"$3"} --stdin) || return 1
    printf '%s 120000\n' "$blob"
  elif [ -f "$file" ]; then
    blob=$(git -C "$1" hash-object ${3:+"$3"} -- "$2") || return 1
    if [ -x "$file" ]; then printf '%s 100755\n' "$blob"; else printf '%s 100644\n' "$blob"; fi
  elif [ -d "$file" ]; then
    printf 'dir -\n'
  else
    printf -- '- -\n'
  fi
}

# keep_restored <blob>: name content a restore removed, past its epoch.
keep_restored() { git -C "$main_root" update-ref "refs/gaia/autonomy-restored/$1" "$1"; }

# keep <blob>...: name each stored blob under refs/gaia/autonomy-saved/<epoch>/,
# so gc never prunes a baseline copy or a restore's saved content. A new
# epoch's build removes the earlier epochs' names.
keep() {
  local blob stream=''
  for blob in "$@"; do
    # update-ref --stdin refuses a ref named twice.
    case "$blob" in *[!0-9a-f]* | '') continue ;; esac
    case "$stream" in *"/$blob "*) continue ;; esac
    stream="${stream}update refs/gaia/autonomy-saved/$EPOCH_NAME/$blob $blob"$'\n'
  done
  [ -z "$stream" ] || printf '%s' "$stream" | git -C "$main_root" update-ref --stdin
}

# unmerged_code <status code>: rc 0 when a porcelain status code marks a conflict.
unmerged_code() {
  case "$1" in DD | AU | UD | UA | DU | AA | UU) return 0 ;; esac
  return 1
}

# conflict_stages <tree> <path>: print one id covering every index stage of the path.
conflict_stages() {
  local listing
  listing=$(git -C "$1" ls-files -s -z -- ":(literal)$2" | tr '\0' '\n') || return 1
  printf '%s' "$listing" | git -C "$1" hash-object --stdin
}

# head_state <tree> <commit> <path>: print "<blob> <mode>" for the path in the
# commit, "- -" when the commit has none.
head_state() {
  local entry
  entry=$(git -C "$1" ls-tree "$2" -- "$3") || return 1
  [ -n "$entry" ] || { printf -- '- -\n'; return 0; }
  # "<mode> <type> <blob>\t<path>"
  entry=${entry%%$'\t'*}
  printf '%s %s\n' "${entry##* }" "${entry%% *}"
}

# index_state <tree> <path>: print "<blob> <mode>" for the path in the index,
# "- -" when the index has none.
index_state() {
  local entry
  entry=$(git -C "$1" ls-files -s -z -- ":(literal)$2" | tr '\0' '\n') || return 1
  [ -n "$entry" ] || { printf -- '- -\n'; return 0; }
  # "<mode> <blob> <stage>\t<path>"
  entry=${entry%%$'\t'*}
  local mode=${entry%% *}
  entry=${entry#* }
  printf '%s %s\n' "${entry%% *}" "$mode"
}

# default_revisions <tree>: the commits the remotes' default branches name.
# A default branch under another name, with no origin/HEAD or upstream/HEAD,
# is known only through init.defaultBranch.
default_revisions() {
  local configured
  git -C "$1" for-each-ref --format='%(objectname)' \
    refs/remotes/origin/HEAD refs/remotes/origin/main refs/remotes/origin/master \
    refs/remotes/upstream/HEAD refs/remotes/upstream/main refs/remotes/upstream/master || return 1
  git -C "$1" show-ref --verify -q refs/remotes/origin/HEAD && return 0
  git -C "$1" show-ref --verify -q refs/remotes/upstream/HEAD && return 0
  configured=$(git -C "$1" config --get init.defaultBranch) || return 0
  # show-ref --verify takes that ref alone: a for-each-ref pattern also takes
  # every ref under it, and rev-parse also finds a tag or branch spelled so.
  git -C "$1" show-ref --verify --hash "refs/remotes/origin/$configured" 2>/dev/null || true
}

# epoch_tips: the commits every branch, remote-tracking ref, tag and worktree
# HEAD named at the epoch's start.
epoch_tips() {
  anchor_holds "$EPOCH_DIRECTORY/tips" || return 1
  cat "$EPOCH_DIRECTORY/tips"
}

# fresh_head <tree> <head>: a tree first seen mid-epoch is recorded at the last
# commit before those made since the epoch began.
fresh_head() {
  local revisions tips default made
  tips=$(epoch_tips) || return 1
  default=$(default_revisions "$1") || return 1
  revisions=$(printf '%s\n' "$2"; for made in $tips $default; do printf '^%s\n' "$made"; done)
  made=$(git -C "$1" rev-list --first-parent --ignore-missing --stdin <<<"$revisions") || return 1
  [ -n "$made" ] || { printf '%s\n' "$2"; return 0; }
  git -C "$1" rev-parse -q --verify "${made##*$'\n'}^1" || printf '\n'
}

# baseline_write <tree> <file> [fresh]: record the tree's HEAD (fresh_head's
# commit when fresh), the time, every dirty, untracked or ignored protected
# path with its index entry, and every conflicted one's index stages (none when
# fresh).
baseline_write() {
  local tree="$1" file="$2" head record path state index stream='' stored=''
  local stages conflicts=''
  head=$(git -C "$tree" rev-parse -q --verify HEAD) || head=''
  if [ -n "${3-}" ] && [ -n "$head" ]; then
    head=$(fresh_head "$tree" "$head") || return 1
  fi
  if [ -z "${3-}" ]; then
    while IFS= read -r -d '' record; do
      [ "$record" != "$SWEEP_LIST_END" ] || break
      path=${record:3}
      state=$(file_state "$tree" "$path" -w) || return 1
      index=$(index_state "$tree" "$path") || return 1
      stream="$stream$path"$'\t'"$state"$'\t'"$index"$'\n'
      stored="$stored ${state% *} ${index% *}"
      if unmerged_code "${record:0:2}"; then
        stages=$(conflict_stages "$tree" "$path") || return 1
        conflicts="$conflicts$path"$'\t'"$stages"$'\n'
      fi
    done < <(git -C "$tree" status --porcelain=v1 -z --untracked-files=all --no-renames -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
    [ "${record-}" = "$SWEEP_LIST_END" ] || return 1
    while IFS= read -r -d '' path; do
      [ "$path" != "$SWEEP_LIST_END" ] || break
      state=$(file_state "$tree" "$path" -w) || return 1
      stream="$stream$path"$'\t'"$state"$'\t- -\n'
      stored="$stored ${state% *}"
    done < <(git -C "$tree" ls-files -z --others --ignored --exclude-standard -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
    [ "${path-}" = "$SWEEP_LIST_END" ] || return 1
    # shellcheck disable=SC2086 # object ids only
    keep $stored || return 1
  fi
  jq -n --arg head "$head" --arg stream "$stream" --arg conflicts "$conflicts" 'def state: split(" ") | {blob: .[0], mode: .[1]};
    {
      head: $head,
      time: (now | floor),
      conflicts: ($conflicts | split("\n") | map(select(length > 0) | split("\t") | {key: .[0], value: .[1]}) | from_entries),
      paths: ($stream | split("\n") | map(select(length > 0) | split("\t") | {key: .[0], value: ((.[1] | state) + {index: (.[2] | state)})}) | from_entries)
    }' >"$file" 2>/dev/null
}

EPOCH_DIRECTORY=''
EPOCH_NAME=''
# epoch_locate: name the epoch from the switch file's expires_at and may_merge
# (a live switch is always enabled), so a usage line edit starts no new one.
epoch_locate() {
  local switch content epoch
  local expiry_pattern='"expires_at"[[:space:]]*:[[:space:]]*"([^"]*)"'
  local merge_pattern='"may_merge"[[:space:]]*:[[:space:]]*(true|false)'
  switch=$(autonomy_file "$tree_root") || return 1
  content=$(<"$switch") || return 1
  [[ "$content" =~ $expiry_pattern ]] || return 1
  epoch=${BASH_REMATCH[1]}
  [[ "$content" =~ $merge_pattern ]] || return 1
  epoch="${epoch}_${BASH_REMATCH[1]}"
  EPOCH_NAME=${epoch//[^A-Za-z0-9]/_}
  EPOCH_DIRECTORY="$main_root/.gaia/local/protected/autonomy-baseline/$EPOCH_NAME"
  ANCHOR="refs/gaia/autonomy-epoch/$EPOCH_NAME"
}

# A build stops starting new trees at this elapsed second of the hook, under
# the registration's 10 s timeout, which would otherwise lose every record.
BUILD_BOUND_SECONDS=6

# epoch_build <directory>: record every tree into it and anchor the files.
# rc 3 when out of time: what is recorded stays, anchored under a building ref,
# and the next build takes it from there.
epoch_build() {
  local building="$1" tree line key tips='' resumed=false stopped=false recorded=0 listed=false
  local -a names=(tips)
  ANCHOR="refs/gaia/autonomy-building/$EPOCH_NAME"
  if anchor_holds "$building/tips" 2>/dev/null; then
    resumed=true
  else
    { rm -rf "$building" && mkdir -p "$building"; } || return 1
    tips=$(git -C "$main_root" for-each-ref --format='%(objectname)' refs/heads refs/remotes refs/tags) || return 1
  fi
  rm -f "$building/trees"
  while IFS= read -r line; do
    case "$line" in
      HEAD\ *) tips="$tips"$'\n'"${line#HEAD }" ;;
      worktree\ *)
        tree=${line#worktree }
        [ -d "$tree" ] || continue
        key=$(autonomy_tree_key "$tree") || return 1
        if [ "$resumed" != true ] || ! anchor_holds "$building/$key.json" 2>/dev/null; then
          if [ "$stopped" = true ] || { [ "$recorded" -gt 0 ] && [ "$SECONDS" -ge "$BUILD_BOUND_SECONDS" ]; }; then
            stopped=true
            continue
          fi
          baseline_write "$tree" "$building/$key.json" || return 1
          recorded=$((recorded + 1))
        fi
        printf '%s\n' "$key" >>"$building/trees" || return 1
        names+=("$key.json")
        ;;
      "$SWEEP_LIST_END") listed=true ;;
    esac
  done < <(git -C "$main_root" worktree list --porcelain && printf '%s\n' "$SWEEP_LIST_END")
  [ "$listed" = true ] || return 1
  [ "$resumed" = true ] || printf '%s\n' "$tips" >"$building/tips" || return 1
  git -C "$main_root" update-ref -d "$ANCHOR" || return 1
  if [ "$stopped" = true ]; then
    anchor_add "$building" ${names[@]+"${names[@]}"} || return 1
    return 3
  fi
  ANCHOR="refs/gaia/autonomy-epoch/$EPOCH_NAME"
  anchor_add "$building" trees ${names[@]+"${names[@]}"}
}

baseline_ensure() {
  local base="${EPOCH_DIRECTORY%/*}" building directory reference marker status=0
  [ -d "$EPOCH_DIRECTORY" ] && { specs_cache_write; return; }
  lock_take || { PREPARE_FAILURE="another session held the baseline lock past the wait bound"; return 1; }
  if [ ! -d "$EPOCH_DIRECTORY" ]; then
    # An anchored epoch with no directory had its baseline removed.
    ! git -C "$main_root" rev-parse -q --verify "$ANCHOR" >/dev/null 2>&1 || { lock_release; return 1; }
    building="$base/.building-$EPOCH_NAME"
    epoch_build "$building" || status=$?
    ANCHOR="refs/gaia/autonomy-epoch/$EPOCH_NAME"
    if [ "$status" -eq 3 ]; then
      PREPARE_FAILURE="recording every worktree's baseline ran past its time bound; what was recorded is kept, and a later call records the rest"
      lock_release
      return 1
    fi
    { [ "$status" -eq 0 ] && mv "$building" "$EPOCH_DIRECTORY"; } || { rm -rf "$building"; lock_release; return 1; }
    for directory in "$base"/* "$base"/.building-*; do
      [ "$directory" = "$EPOCH_DIRECTORY" ] || rm -rf "$directory"
    done
    git -C "$main_root" for-each-ref --format='%(refname)' refs/gaia/autonomy-epoch refs/gaia/autonomy-building refs/gaia/autonomy-saved |
      while IFS= read -r reference; do
        case "$reference" in "$ANCHOR" | "refs/gaia/autonomy-saved/$EPOCH_NAME/"*) ;; *) printf 'delete %s\n' "$reference" ;; esac
      done | git -C "$main_root" update-ref --stdin
    # A pending-park marker another epoch left holds nothing in this one.
    for marker in "$main_root/.gaia/local/protected/autonomy-pending-park"/*; do
      [ ! -f "$marker" ] || [ "$(jq -r '.epoch // ""' "$marker" 2>/dev/null)" = "$EPOCH_NAME" ] || rm -f "$marker"
    done
  fi
  lock_release
  specs_cache_write
}

# prepare: locate the epoch, read the protected set, record the baseline.
PREPARE_FAILURE=''
prepare() {
  epoch_locate || { PREPARE_FAILURE="the switch file cannot be read"; return 1; }
  load_specs || { PREPARE_FAILURE="the protected set cannot be read"; return 1; }
  baseline_ensure || { PREPARE_FAILURE="${PREPARE_FAILURE:-the baseline cannot be recorded}"; return 1; }
}

# baseline_file <tree>: print the tree's baseline, recording a tree first seen
# in this epoch with nothing dirty. A recorded tree (the `trees` index at the
# epoch's start, the anchor after it) whose file is gone or rewritten cannot be
# verified.
baseline_file() {
  local key file
  key=$(autonomy_tree_key "$1") || return 1
  file="$EPOCH_DIRECTORY/$key.json"
  if [ ! -f "$file" ]; then
    anchor_holds "$EPOCH_DIRECTORY/trees" || return 1
    ! grep -qxF -- "$key" "$EPOCH_DIRECTORY/trees" || return 1
    lock_take || return 1
    if [ ! -f "$file" ]; then
      { ! anchored "$key.json" >/dev/null && baseline_write "$1" "$file" fresh &&
        anchor_add "$EPOCH_DIRECTORY" "$key.json"; } || { lock_release; return 1; }
    fi
    lock_release
  fi
  if ! anchor_holds "$file" "$SPECS_CACHE" "$EPOCH_DIRECTORY/tips"; then
    # Another call may be writing it; wait for its anchor.
    lock_take || return 1
    lock_release
    anchor_holds "$file" "$SPECS_CACHE" "$EPOCH_DIRECTORY/tips" || return 1
  fi
  printf '%s\n' "$file"
}

# revisions <included> <excluded>: one revision per line for `git log --stdin`.
revisions() {
  local revision
  for revision in $1; do printf '%s\n' "$revision"; done
  for revision in $2; do printf '^%s\n' "$revision"; done
}

# merged_holds <tree> <path> <state> <merge-tree argument>...: rc 0 when that
# merge is clean on the path and leaves it in that state.
merged_holds() {
  local tree="$1" path="$2" state="$3" output result status=0
  shift 3
  output=$(git -C "$tree" merge-tree --write-tree --no-messages --name-only "$@") || status=$?
  [ "$status" -le 1 ] || return 1
  result=${output%%$'\n'*}
  case "${output#"$result"}"$'\n' in *$'\n'"$path"$'\n'*) return 1 ;; esac
  [ "$(head_state "$tree" "$result" "$path")" = "$state" ]
}

# reproduced <tree> <commit> <path> <originals>: rc 0 when git alone gives the
# commit's content of the path: the merge of its two parents, or one of the
# originals replayed onto its parent (a rebase whose context changed). The
# parents' and originals' own commits are judged separately.
reproduced() {
  local line state original
  local -a parents
  line=$(git -C "$1" rev-list --parents -n 1 "$2") || return 1
  # shellcheck disable=SC2206 # object ids only
  parents=($line)
  state=$(head_state "$1" "$2" "$3") || return 1
  case "${#parents[@]}" in
    3) merged_holds "$1" "$3" "$state" "${parents[1]}" "${parents[2]}" ;;
    2)
      for original in $4; do
        git -C "$1" rev-parse -q --verify "$original^" >/dev/null 2>&1 || continue
        on_base "$1" "$original^" "${parents[1]}" "$original" || return 1
        merged_holds "$1" "$3" "$state" ${ON_BASE[@]+"${ON_BASE[@]}"} && return 0
      done
      return 1
      ;;
    *) return 1 ;;
  esac
}

# commits_explained <tree> <base head> <head> <path>: rc 0 when every commit in
# between that touches the path is on a remote default branch, existed at the
# epoch's start, is patch-identical to a commit reachable from the base head or
# such a ref but not from a remote default branch, or is one reproduced; 1 when
# one is not, the unexplained ones named in UNEXPLAINED; 2 on error.
UNEXPLAINED=''
commits_explained() {
  local default tips made known='' originals identity commit
  local -a show=(--no-color --no-ext-diff --no-textconv --no-renames '--format=commit %H')
  UNEXPLAINED=''
  explain_refs "$1" || return 2
  default=$DEFAULT_REVISIONS
  tips=$EPOCH_TIPS
  made=$(revisions "$3" "$2 $default $tips" | git -C "$1" log --ignore-missing --format=%H --stdin -- ":(literal)$4") || return 2
  [ -n "$made" ] || return 0
  known=$(revisions "$2 $tips" "$default" | git -C "$1" log --ignore-missing --stdin -p ${show[@]+"${show[@]}"} -- ":(literal)$4" | git -C "$1" patch-id --verbatim) || return 2
  for commit in $made; do
    identity=$(git -C "$1" show -p ${show[@]+"${show[@]}"} "$commit" -- ":(literal)$4" | git -C "$1" patch-id --verbatim) || return 2
    identity=${identity%% *}
    [ -n "$identity" ] && case $'\n'"$known" in *$'\n'"$identity "*) continue ;; esac
    originals=$(revisions "$2 $tips" "$default" | git -C "$1" log --ignore-missing --no-merges --format=%H --stdin -- ":(literal)$4") || return 2
    reproduced "$1" "$commit" "$4" "$originals" && continue
    UNEXPLAINED="$UNEXPLAINED $commit"
  done
  [ -z "$UNEXPLAINED" ]
}

# explain_refs <tree>: read the remote default branches and the epoch's tips
# once per hook run; every path's judgement below takes them from here.
# The tips file is checked against the anchor with the baseline (TIPS_HELD).
DEFAULT_REVISIONS=''
EPOCH_TIPS=''
EXPLAIN_REFS_READ=false
TIPS_HELD=false
explain_refs() {
  [ "$EXPLAIN_REFS_READ" != true ] || return 0
  DEFAULT_REVISIONS=$(default_revisions "$1") || return 1
  if [ "$TIPS_HELD" = true ]; then
    IFS= read -r -d '' EPOCH_TIPS <"$EPOCH_DIRECTORY/tips"
    [ -n "$EPOCH_TIPS" ] || return 1
  else
    EPOCH_TIPS=$(epoch_tips) || return 1
  fi
  EXPLAIN_REFS_READ=true
}

# range_touched <tree> <base> <head>: add to TOUCHED, once per range, every
# protected path a commit between them outside the default branches and the
# epoch's tips changes, a merge only on the paths it differs on from every
# parent. That is a superset of what `git log -- <path>` names for each path,
# so a path outside it has no commit to explain, whatever the path count.
TOUCHED=$'\n'
range_touched() {
  local record
  case "$TOUCHED" in *$'\n'"$2 $3"$'\n'*) return 0 ;; esac
  explain_refs "$1" || return 1
  while IFS= read -r -d '' record; do
    [ "$record" != "$SWEEP_LIST_END" ] || break
    # The commit ids land here too, and never name a protected path.
    record=${record#$'\n'}
    [ -z "$record" ] || TOUCHED="$TOUCHED$2 $3"$'\t'"$record"$'\n'
  done < <(revisions "$3" "$2 $DEFAULT_REVISIONS $EPOCH_TIPS" |
    git -C "$1" log --ignore-missing --stdin --format=%H -c --name-only -z --no-renames -- ${SPECS[@]+"${SPECS[@]}"} &&
    printf '%s\0' "$SWEEP_LIST_END")
  [ "${record-}" = "$SWEEP_LIST_END" ] || return 1
  TOUCHED="$TOUCHED$2 $3"$'\n'
}

# lookup <lines> <key>: set FOUND to what follows "<key>\t" on its line, rc 1
# when no line starts so. A `${lines#*<key>}` is quadratic in the length of
# the lines, which grows with the paths a merge changed.
FOUND=''
lookup() {
  local before
  case "$1" in *$'\n'"$2"$'\t'*) ;; *) return 1 ;; esac
  before=${1%%$'\n'"$2"$'\t'*}
  FOUND=${1:${#before}+${#2}+2}
  FOUND=${FOUND%%$'\n'*}
}

# explained <tree> <base> <head> <path>: commits_explained, decided once per
# range and path, and without a walk for a path no commit in the range touches.
VERDICTS=$'\n'
explained() {
  local status=0
  if lookup "$VERDICTS" "$2 $3 $4"; then
    UNEXPLAINED=${FOUND#*$'\t'}
    return "${FOUND%%$'\t'*}"
  fi
  range_touched "$1" "$2" "$3" || return 2
  UNEXPLAINED=''
  case "$TOUCHED" in *$'\n'"$2 $3"$'\t'"$4"$'\n'*) commits_explained "$@" || status=$? ;; esac
  [ "$status" -eq 2 ] || VERDICTS="$VERDICTS$2 $3 $4"$'\t'"$status"$'\t'"$UNEXPLAINED"$'\n'
  return "$status"
}

# carry_edit <tree> <base state> <ours state> <theirs state>: set CARRIED to the
# state holding both ours' and theirs' changes to the base; rc 1 when they do
# not merge as text (an absent state, a link or a mode difference, which git is never
# asked to merge, or a conflict or a binary, which git merge-file exits
# non-zero on), 2 on error.
CARRIED=''
carry_edit() {
  local tree="$1" base="$2" ours="$3" theirs="$4" scratch status=0 blob=''
  [ "$ours" != "$theirs" ] || { CARRIED=$theirs; return 0; }
  case "${base#* } ${ours#* } ${theirs#* }" in
    '100644 100644 100644' | '100755 100755 100755') ;;
    *) return 1 ;;
  esac
  # A template, since macOS mktemp ignores TMPDIR without one: a kill before the
  # RETURN trap fires then leaves the folder in the caller's temp root.
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/autonomy-sweep.XXXXXX") || return 2
  trap 'rm -rf "$scratch"; trap - RETURN' RETURN
  if git -C "$tree" cat-file blob "${base% *}" >"$scratch/base" &&
    git -C "$tree" cat-file blob "${ours% *}" >"$scratch/ours" &&
    git -C "$tree" cat-file blob "${theirs% *}" >"$scratch/theirs"; then
    git -C "$tree" merge-file -q -p "$scratch/ours" "$scratch/base" "$scratch/theirs" >"$scratch/merged" 2>/dev/null || status=1
    [ "$status" -ne 0 ] || blob=$(git -C "$tree" hash-object -w --no-filters -- "$scratch/merged") || status=2
  else
    status=2
  fi
  [ "$status" -ne 0 ] || CARRIED="$blob ${ours#* }"
  return "$status"
}

# changed_states <tree> <from> <to>: print "<path>\t<from state>\t<to state>"
# for each protected path that differs between the two, in one diff.
changed_states() {
  local record meta='' from to
  local -a fields
  while IFS= read -r -d '' record; do
    [ "$record" != "$SWEEP_LIST_END" ] || break
    if [ -z "$meta" ]; then
      meta=$record
      continue
    fi
    # ":<from mode> <to mode> <from blob> <to blob> <status>"
    # shellcheck disable=SC2206 # five words, split on purpose
    fields=(${meta#:})
    from="${fields[2]} ${fields[0]}"
    to="${fields[3]} ${fields[1]}"
    [ "${fields[0]}" != 000000 ] || from='- -'
    [ "${fields[1]}" != 000000 ] || to='- -'
    printf '%s\t%s\t%s\n' "$record" "$from" "$to"
    meta=''
  done < <(git -C "$1" diff --raw -z --no-abbrev --no-renames "$2" "$3" -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
  [ "${record-}" = "$SWEEP_LIST_END" ]
}

VIOLATIONS=''
CONFLICTED=''

# log_change <tree> <header> <text>: one decision log line, best effort.
log_change() {
  local branch
  branch=$(git -C "$1" branch --show-current 2>/dev/null) || branch=''
  autonomy_log_decision "$GAIA_HOOK_SESSION_ID" "$branch" "$2" "$3" "$tree_root" || true
}

# restore <tree> <path> <trusted blob> <trusted mode> <current blob>: save the
# current content, put the trusted content back, log it.
restore() {
  local tree="$1" path="$2" blob="$3" mode="$4" file="$1/$2" saved saved_mode='' restored branch outcome
  case "$5" in
    -) saved=deleted ;;
    dir) saved='' ;;
    *)
      saved=$(file_state "$tree" "$path" -w) || return 1
      saved_mode=${saved#* }
      saved=${saved%% *}
      keep "$saved" && keep_restored "$saved" || return 1
      ;;
  esac
  [ -n "$saved" ] || return 1
  if [ "$blob" = - ]; then
    rm -f -- "$file" || return 1
    restored=absent
  else
    mkdir -p -- "${file%/*}" || return 1
    rm -f -- "$file" || return 1
    if [ "$mode" = 120000 ]; then
      ln -s -- "$(git -C "$tree" cat-file blob "$blob")" "$file" || return 1
    else
      git -C "$tree" cat-file blob "$blob" >"$file" || return 1
      if [ "$mode" = 100755 ]; then chmod +x "$file"; else chmod -x "$file"; fi
    fi
    restored=$blob
  fi
  log_change "$tree" "Protected change restored" "$tree/$path saved $saved restored $restored"
  if [ "$saved" = deleted ]; then
    VIOLATIONS="$VIOLATIONS"$'\n'"- $tree/$path was deleted and has been restored."
  else
    if [ "$blob" = - ]; then outcome='is not there in the trusted state, so it has been removed; its content'; else outcome='has been put back to its trusted content; the changed content'; fi
    VIOLATIONS="$VIOLATIONS"$'\n'"- $tree/$path $outcome is saved as blob $saved; a human can reapply it with: $(reapply "$tree" "$file" "$saved" "$saved_mode")"
  fi
}

# reapply <tree> <file> <blob> <mode>: the command that brings the saved content
# back with its mode.
reapply() {
  local tree file
  tree=$(printf '%q' "$1")
  file=$(printf '%q' "$2")
  # shellcheck disable=SC2016 # the printed command substitutes when a human runs it
  case "$4" in
    120000) printf 'ln -sfn -- "$(git -C %s cat-file blob %s)" %s' "$tree" "$3" "$file" ;;
    100755) printf 'rm -f -- %s && git -C %s cat-file blob %s > %s && chmod +x %s' "$file" "$tree" "$3" "$file" "$file" ;;
    *) printf 'rm -f -- %s && git -C %s cat-file blob %s > %s' "$file" "$tree" "$3" "$file" ;;
  esac
}

# index_set <tree> <path> <state>: give the index the trusted entry.
index_set() {
  if [ "${3% *}" = - ]; then
    git -C "$1" update-index --force-remove -- "$2"
  else
    git -C "$1" update-index --add --cacheinfo "${3#* },${3% *},$2"
  fi
}

# commit_report <tree> <path> <commits> <trusted state> <undone>: record each
# commit not yet held. <undone> is false when the sweep changes neither the
# file nor its index entry.
commit_report() {
  local commit state quoted untouched=''
  if [ "$5" != true ]; then
    untouched=' The file on disk already holds the trusted content, so nothing there was undone.'
    [ "${4% *}" != - ] || untouched=' The file is not on disk, which is its trusted state, so nothing there was undone.'
  fi
  quoted=$(printf '%q' "$1")
  for commit in $3; do
    git -C "$1" rev-parse -q --verify "refs/gaia/autonomy-held/$commit" >/dev/null 2>&1 && continue
    git -C "$1" update-ref "refs/gaia/autonomy-held/$commit" "$commit" || return 1
    state=$(head_state "$1" "$commit" "$2") || return 1
    log_change "$1" "Protected commit held" "$1/$2 commit $commit holds ${state% *} trusted ${4% *}"
    VIOLATIONS="$VIOLATIONS"$'\n'"- $1/$2: commit $commit changes it and nothing explains that commit.$untouched The branch still carries it, so the park does not push it; a human drops it, or accepts it with the switch off: git -C $quoted update-ref -d refs/gaia/autonomy-held/$commit, then git -C $quoted restore --source=HEAD --staged --worktree -- $(printf '%q' "$2") and the same for every other protected file the commit changes (with the switch live, the next sweep holds it again)"
  done
}

# settled <tree> <head>: rc 0 when, a moment later, git holds no index lock
# there and HEAD is where the sweep read it. A checkout, merge or pull writes
# files before it moves HEAD, and restoring then would undo its work.
settled() {
  local directory head
  sleep 0.3
  directory=$(git -C "$1" rev-parse --absolute-git-dir) || return 1
  [ ! -e "$directory/index.lock" ] || return 1
  head=$(git -C "$1" rev-parse -q --verify HEAD) || head=''
  [ "$head" = "$2" ]
}

# sweep_once <tree>: restore every unexplained change to the protected set
# there. rc 1 when the tree cannot be verified, 3 when git was mid-operation
# and nothing was touched.
sweep_once() {
  local tree="$1" file base_head head record code path candidates=$'\n' staged=$'\n' line
  local trusted trusted_index current head_entry index status entries
  local conflicted='' conflicted_paths=$'\n' operation=false stable=false made index_wrong
  local dirty=$'\n' changed=$'\n' operation_changed=$'\n' change git_directory
  local base_entry overlap stages recorded_stages undone
  # Bytes, not characters: in a UTF-8 locale bash matches a pattern against
  # these path lists many times slower.
  local LC_ALL=C
  file=$(baseline_file "$tree") || return 1
  # baseline_file checked the tips file with the baseline.
  TIPS_HELD=true
  # Line 1 the HEAD, then "<path>\t<blob> <mode>\t<index blob> <index mode>".
  entries=$(jq -r '.head, (.paths | to_entries[] | "\(.key)\t\(.value.blob) \(.value.mode)\t\(.value.index.blob) \(.value.index.mode)")' "$file" 2>/dev/null) || return 1
  base_head=${entries%%$'\n'*}
  case "$entries" in *$'\n'*) entries=$'\n'"${entries#*$'\n'}"$'\n' ;; *) entries=$'\n' ;; esac
  # The session tree's HEAD was read with its root; PostToolUse runs after the
  # call, so that read is already the call's result.
  if [ "$tree" = "$tree_root" ] && [ -n "$OWN_HEAD" ]; then
    head=$OWN_HEAD
  else
    head=$(git -C "$tree" rev-parse -q --verify HEAD) || head=''
  fi

  while IFS= read -r -d '' record; do
    [ "$record" != "$SWEEP_LIST_END" ] || break
    code=${record:0:2}
    path=${record:3}
    [ "$code" != '??' ] || ! unswept "$tree" "$path" || continue
    if unmerged_code "$code"; then
      # A conflict standing as the baseline recorded it, on disk and in every
      # index stage, is the human's, from before the epoch: it does not park.
      current=''
      recorded_stages=''
      if lookup "$entries" "$path"; then
        current=$(file_state "$tree" "$path") || return 1
        stages=$(conflict_stages "$tree" "$path") || return 1
        recorded_stages=$(jq -r --arg path "$path" '.conflicts[$path] // ""' "$file" 2>/dev/null) || return 1
      fi
      if [ -z "$recorded_stages" ] || [ "$stages" != "$recorded_stages" ] || [ "$current" != "${FOUND%%$'\t'*}" ]; then
        conflicted="$conflicted"$'\n'"- $tree/$path"
        conflicted_paths="$conflicted_paths$path"$'\n'
      fi
    else
      case "$code" in [!\ \?!]*) staged="$staged$path"$'\n' ;; esac
    fi
    candidates="$candidates$path"$'\n'
    dirty="$dirty$path"$'\n'
  done < <(git -C "$tree" status --porcelain=v1 -z --untracked-files=all --no-renames -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
  [ "${record-}" = "$SWEEP_LIST_END" ] || return 1

  while IFS= read -r -d '' path; do
    [ "$path" != "$SWEEP_LIST_END" ] || break
    ! unswept "$tree" "$path" || continue
    case "$candidates" in *$'\n'"$path"$'\n'*) ;; *) candidates="$candidates$path"$'\n' ;; esac
    dirty="$dirty$path"$'\n'
  done < <(git -C "$tree" ls-files -z --others --ignored --exclude-standard -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
  [ "${path-}" = "$SWEEP_LIST_END" ] || return 1

  while IFS= read -r line; do
    [ -n "$line" ] || continue
    path=${line%%$'\t'*}
    # A baseline path with no index entry was untracked.
    [ "${line##*$'\t'}" != '- -' ] || ! unswept "$tree" "$path" || continue
    case "$candidates" in *$'\n'"$path"$'\n'*) ;; *) candidates="$candidates$path"$'\n' ;; esac
  done <<<"$entries"

  if [ "$head" != "$base_head" ]; then
    [ -n "$base_head" ] && [ -n "$head" ] || return 1
    # One diff gives both commits' state of every path that differs.
    changed=$'\n'$(changed_states "$tree" "$base_head" "$head")$'\n' || return 1
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      path=${line%%$'\t'*}
      case "$candidates" in *$'\n'"$path"$'\n'*) ;; *) candidates="$candidates$path"$'\n' ;; esac
    done <<<"$changed"
  fi

  # A merge, rebase, cherry-pick or revert in progress explains what it
  # wrote, whether or not it stopped on a protected path. With no candidate
  # there is nothing for it to explain.
  git_directory=''
  [ "$tree" != "$tree_root" ] || git_directory=$OWN_GIT_DIRECTORY
  if [ "$candidates" != $'\n' ] && operation_in_progress "$tree" "$git_directory"; then
    # A result git cannot compute (a pick or revert of a root commit) explains
    # nothing: every path is judged as if no operation ran, and a conflicted
    # protected path still parks unless it stands as the baseline recorded it.
    if operation_result "$tree" 2>/dev/null; then
      operation=true
      operation_changed=$'\n'$(changed_states "$tree" "$head" "$OPERATION_TREE")$'\n' || return 1
    fi
  else
    conflicted=''
    conflicted_paths=$'\n'
  fi

  while IFS= read -r path; do
    [ -n "$path" ] || continue
    case "$conflicted_paths" in *$'\n'"$path"$'\n'*) continue ;; esac
    trusted=''
    if lookup "$entries" "$path"; then
      trusted_index=${FOUND#*$'\t'}
      trusted=${FOUND%%$'\t'*}
    fi
    # "<base state>\t<head state>" when HEAD moved and the path differs.
    change=''
    ! lookup "$changed" "$path" || change=$FOUND
    if [ -z "$trusted" ]; then
      if [ -n "$change" ]; then
        trusted=${change%%$'\t'*}
      elif [ -n "$base_head" ]; then
        trusted=$(head_state "$tree" "$base_head" "$path") || return 1
      else
        trusted='- -'
      fi
      trusted_index=$trusted
    fi
    # A path git lists nowhere as dirty is HEAD's on disk.
    case "$dirty" in
      *$'\n'"$path"$'\n'*) current=$(file_state "$tree" "$path") || return 1 ;;
      *) if [ -n "$change" ]; then current=${change#*$'\t'}; else current=$(file_state "$tree" "$path") || return 1; fi ;;
    esac
    made=''
    overlap=false
    # Only a path the two HEADs differ on has a commit to explain it. Any other
    # keeps the baseline's content, so a discard of the human's recorded edit is
    # restored after HEAD moved too.
    if [ -n "$change" ]; then
      head_entry=${change#*$'\t'}
      status=0
      explained "$tree" "$base_head" "$head" "$path" || status=$?
      case "$status" in
        0)
          base_entry=${change%%$'\t'*}
          if [ "$trusted" = "$base_entry" ]; then
            trusted=$head_entry
            trusted_index=$head_entry
          else
            # The human's recorded edit: the commits never permit dropping it.
            status=0
            carry_edit "$tree" "$base_entry" "$trusted" "$head_entry" || status=$?
            case "$status" in
              0)
                trusted=$CARRIED
                trusted_index=$head_entry
                ;;
              1)
                overlap=true
                [ "$trusted_index" != "$base_entry" ] || trusted_index=$head_entry
                ;;
              *) return 1 ;;
            esac
          fi
          ;;
        1) [ "$head_entry" = "$trusted" ] || made=$UNEXPLAINED ;;
        *) return 1 ;;
      esac
    fi
    # What the merge, rebase, cherry-pick or revert in progress itself wrote.
    if [ "$operation" = true ] && [ "$current" != "$trusted" ] && [ -z "$made" ]; then
      if lookup "$operation_changed" "$path" && [ "$current" = "${FOUND#*$'\t'}" ]; then
        status=0
        explained "$tree" "$head" "$OPERATION_SOURCE" "$path" || status=$?
        [ "$status" -ne 2 ] || return 1
        [ "$status" -ne 0 ] || continue
      fi
    fi
    index_wrong=false
    case "$staged" in
      *$'\n'"$path"$'\n'*)
        index=$(index_state "$tree" "$path") || return 1
        [ "$index" = "$trusted" ] || [ "$index" = "$trusted_index" ] || index_wrong=true
        ;;
    esac
    [ "$current" != "$trusted" ] || [ "$index_wrong" = true ] || [ -n "$made" ] || continue
    if [ "$stable" != true ]; then
      settled "$tree" "$head" || return 3
      stable=true
    fi
    undone=true
    [ "$current" != "$trusted" ] || [ "$index_wrong" = true ] || undone=false
    commit_report "$tree" "$path" "$made" "$trusted" "$undone" || return 1
    if [ "$current" != "$trusted" ]; then
      index=$(index_state "$tree" "$path") || return 1
      restore "$tree" "$path" "${trusted% *}" "${trusted#* }" "${current% *}" || return 1
      # The index holds what was on disk: it was staged or committed.
      [ "$index" != "$current" ] || index_wrong=true
      if [ "$overlap" = true ]; then
        if [ "${trusted% *}" = - ]; then
          VIOLATIONS="$VIOLATIONS"$'\n'"- $tree/$path: its uncommitted deletion from switch-on conflicts with what HEAD now holds, so it has been deleted again."
        else
          keep_restored "${trusted% *}" || return 1
          VIOLATIONS="$VIOLATIONS"$'\n'"- $tree/$path: its uncommitted work from switch-on does not merge with what HEAD now holds, so that work has been put back; it is kept as blob ${trusted% *}; a human can reapply it with: $(reapply "$tree" "$tree/$path" "${trusted% *}" "${trusted#* }")"
        fi
      fi
    fi
    # A staged blob the restore did not already save.
    if [ "$index_wrong" = true ] && [ "$index" != "$current" ]; then
      if [ "${index% *}" = - ]; then
        log_change "$tree" "Protected change restored" "$tree/$path unstaged deletion restored ${trusted_index% *}"
        VIOLATIONS="$VIOLATIONS"$'\n'"- $tree/$path: its staged deletion has been unstaged."
      else
        keep "${index% *}" && keep_restored "${index% *}" || return 1
        log_change "$tree" "Protected change restored" "$tree/$path unstaged ${index% *} restored ${trusted_index% *}"
        VIOLATIONS="$VIOLATIONS"$'\n'"- $tree/$path: a staged change to it, blob ${index% *}, has been unstaged; a human can stage it again with: git -C $(printf '%q' "$tree") update-index --add --cacheinfo ${index#* },${index% *},$(printf '%q' "$path")"
      fi
    fi
    [ "$index_wrong" != true ] || index_set "$tree" "$path" "$trusted_index" || return 1
  done <<<"$candidates"
  CONFLICTED="$CONFLICTED$conflicted"
  return 0
}

# sweep <tree>: sweep_once, read again while git is mid-operation there. A lock
# or a moving HEAD that does not clear leaves the tree unverified.
sweep() {
  local attempt=0 status
  while :; do
    status=0
    sweep_once "$1" || status=$?
    [ "$status" -eq 3 ] || return "$status"
    attempt=$((attempt + 1))
    [ "$attempt" -lt 6 ] || return 1
    [ "$1" != "$tree_root" ] || OWN_HEAD=''
  done
}

# report: refuse with every violation and conflict the sweeps found, or return.
report() {
  local reason=''
  if [ -n "$VIOLATIONS" ]; then
    hold "protected change found"
    reason="a change to the protected set (.gaia/autonomy-protected-paths.json) that nothing explains was found. Those files govern the harness, so a change to them needs a human. What was found, and what was undone:$VIOLATIONS"$'\n'
  fi
  if [ -n "$CONFLICTED" ]; then
    hold "protected path conflicted"
    reason="${reason}a merge, rebase, cherry-pick or revert is in progress with these protected paths conflicted, and only a human resolves them:$CONFLICTED"$'\n'
  fi
  [ -n "$reason" ] || return 0
  respond "$reason$(next_step) Do not retry the change by another tool, shell shape or path."
}

[ -n "$main_root" ] && [ -n "$tree_root" ] || unverified "the main checkout or this session's tree cannot be resolved"

# refuse_held: the refusal while the tree's marker stands, whatever wrote it.
refuse_held() {
  describe_held
  respond "the autonomy sweep holds this tree, for a change to a protected path, a conflict in one or a failed check of the protected set.$HELD_TEXT$(next_step)"
}

# stop_unverified <reason>: a stop already held once ends, but the tree is
# still held; with no marker to hold it, `continue: false` ends the run.
stop_unverified() {
  hold "unverified: $1"
  describe_held
  [ "$HOLD_FAILED" != true ] || respond "the sweep cannot verify the protected set ($1).$HELD_TEXT$(next_step)"
  exit 0
}

epoch_locate || true
drop_stale_hold

case "$GAIA_HOOK_EVENT" in
  PreToolUse)
    # The name check first: it spares every other call the jq process.
    if [[ "$GAIA_HOOK_COMMAND" == *park* ]] && from_subagent && runs_a_park "$GAIA_HOOK_COMMAND"; then
      respond "a park ends the whole run, which only the main session decides, so this park is refused. $GAIA_SUBAGENT_REPORT"
    fi
    park_command_is "$GAIA_HOOK_COMMAND" && exit 0
    if [ -n "$pending_file" ] && [ -e "$pending_file" ]; then
      read_only_tool && exit 0
      refuse_held
    fi
    prepare || unverified "$PREPARE_FAILURE"
    sweep "$tree_root" || unverified "the sweep of $tree_root failed"
    if [ "$main_root" != "$tree_root" ]; then
      sweep "$main_root" || unverified "the sweep of $main_root failed"
    fi
    report
    ;;
  PostToolUse | PostToolUseFailure)
    prepare || unverified "$PREPARE_FAILURE"
    sweep "$tree_root" || unverified "the sweep of $tree_root failed"
    report
    ;;
  Stop | SubagentStop)
    stop_active=$(jq -r '.stop_hook_active // false | tostring' <<<"$payload" 2>/dev/null) || stop_active=false
    prepare || { [ "$stop_active" != true ] || stop_unverified "$PREPARE_FAILURE"; unverified "$PREPARE_FAILURE"; }
    sweep "$tree_root" || {
      [ "$stop_active" != true ] || stop_unverified "the sweep of $tree_root failed"
      unverified "the sweep of $tree_root failed"
    }
    # A write into the main checkout in the session's last call has no later
    # PreToolUse to catch it.
    if [ "$main_root" != "$tree_root" ]; then
      sweep "$main_root" || {
        [ "$stop_active" != true ] || stop_unverified "the sweep of $main_root failed"
        unverified "the sweep of $main_root failed"
      }
    fi
    # A stop already held once ends: the marker still holds the next call.
    [ "$stop_active" != true ] || { [ -z "$VIOLATIONS$CONFLICTED" ] || hold "protected change found"; exit 0; }
    report
    if [ -n "$pending_file" ] && [ -e "$pending_file" ]; then
      refuse_held
    fi
    ;;
  SessionStart)
    prepare || unverified "$PREPARE_FAILURE"
    sweep "$tree_root" || unverified "the sweep of $tree_root failed"
    report
    if [ -n "$pending_file" ] && [ -e "$pending_file" ]; then
      refuse_held
    fi
    ;;
  ConfigChange)
    source=$(jq -r '.source // "" | strings' <<<"$payload" 2>/dev/null) || source=''
    case "$source" in user_settings | project_settings | local_settings | skills) ;; *) exit 0 ;; esac
    prepare || unverified "$PREPARE_FAILURE"
    sweep "$tree_root" || unverified "the sweep of $tree_root failed"
    report
    respond "a change to the $source configuration is refused while the switch is live; the session keeps the configuration it started with."
    ;;
esac
exit 0
