#!/usr/bin/env bash
# The autonomy sweep: while the autonomy switch is live, judge what a call did
# to the protected set (.gaia/autonomy-protected-paths.json) on disk, never how
# a command is spelled. It runs on PreToolUse for every tool, PostToolUse for
# Bash, Stop, SubagentStop, SessionStart and ConfigChange. With the switch off
# it exits before reading its payload or loading a library.
#
# EPOCH AND BASELINE. One content of the switch file is one epoch. The first
# call of an epoch records, for every tree `git worktree list` names, its HEAD,
# the time, and the content and mode of every protected path that is dirty,
# untracked or gitignored there, each stored in the object database, under
# <main>/.gaia/local/protected/autonomy-baseline/<epoch>/. A tree first seen
# later is recorded at its HEAD with nothing dirty. The human's uncommitted
# protected work is therefore trusted content, never a violation.
#
# EXPLAINED. A changed protected path is explained when its content and mode
# equal the baseline's, or equal the current HEAD's and every commit between
# the baseline HEAD and the current HEAD that touches it is reachable from the
# remote default branch or was authored before the baseline. That covers a
# merge or pull of main, a checkout, a rebase and a fast-forward.
#
# ON A VIOLATION the current content is saved with `git hash-object -w`, the
# trusted content is restored (a created file removed, a deleted one brought
# back, the mode reset), the decision log records it, and the tree's
# pending-park marker is written. While that marker stands, PreToolUse refuses
# every call but Read, Grep, Glob and the park command; autonomy-park.sh
# removes it. PostToolUse cannot stop Claude (its block is feedback only), so
# that hold is what stops the run. A protected path left conflicted by a
# merge, rebase, cherry-pick or revert in progress parks without a restore, so
# the operation can still be aborted.
#
# WHICH TREES. The session's own tree (the payload cwd's) on every event. A
# worktree session's PreToolUse also sweeps the main checkout: Claude Code
# reports nothing that names a Bash write into another tree, so a write into
# the main checkout during a call is caught at the next call's PreToolUse, as
# a background writer's is. So a human who edits a protected file in the main
# checkout during an epoch parks every unattended worktree session, and the
# edit is restored (its content kept as a blob). A sibling worktree is swept
# when a session works in it. .gaia/local/protected/ is never swept: hooks write there during a
# run, and block-audit-loop-write.sh owns it.
#
# FAIL CLOSED. Any git failure, an unreadable tree or baseline, an unloadable
# library or a lock not taken in time refuses the call and parks: an error is
# never read as clean. With the switch file present and jq missing, every call
# but a read is refused. A crashed or timed-out run is refused by the
# PreToolUse registration's onFailure "block".
#
# HONEST LIMITS. A protected file changed by a Bash call exists, changed, for
# the rest of that call (accepted). A settings rewrite reaches the hook
# registrations about a second after the write; ConfigChange blocks it, but the
# next call may still run on the old hooks. Recognising the park command reads
# the command text only to allow it: its effects are swept like any call's.
#
# Bash 3.2 compatible.
set -uo pipefail

_sweep_directory="${BASH_SOURCE[0]%/*}"
[ "$_sweep_directory" != "${BASH_SOURCE[0]}" ] || _sweep_directory=.

# Switch-off fast exit: no fork, no library, no payload read. Every tool call
# pays this, so it is the hook's whole cost while the switch is off. The tree
# is the one holding this script; a worktree's .gaia/local links to the main
# checkout's, so the switch is found from any tree. Only a tree with no
# .gaia/local (one never provisioned) takes the resolver below.
_sweep_switch="$_sweep_directory/../../.gaia/local/protected/autonomy.json"
if [ ! -e "$_sweep_switch" ] && [ -d "$_sweep_directory/../../.gaia/local" ]; then
  exit 0
fi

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

# refuse_plain <reason>: refuse without jq. PreToolUse, PostToolUse and
# ConfigChange take exit 2 with the reason on stderr; Stop and SubagentStop
# exit 0 so a refusal can never loop the stop; SessionStart puts the reason in
# Claude's context.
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

# A tree with no .gaia/local: find the switch through the main checkout.
if [ ! -d "$_sweep_directory/../../.gaia/local" ]; then
  # shellcheck source=/dev/null
  . "$_sweep_scripts/main-root-lib.sh" 2>/dev/null || exit 0
  _sweep_main=$(gaia_resolve_main_root "$_sweep_directory/../.." 2>/dev/null) || exit 0
  [ -n "$_sweep_main" ] && [ -e "$_sweep_main/.gaia/local/protected/autonomy.json" ] || exit 0
fi

# With jq missing, a read passes and every other call is refused; Stop and
# SessionStart take refuse_plain so a refusal cannot loop the stop.
if ! command -v jq >/dev/null 2>&1; then
  read_only_tool && exit 0
  case "$_sweep_event" in
    Stop | SubagentStop | SessionStart) refuse_plain "jq is not on PATH and the switch file is present, so the protected set cannot be checked. Install jq, or have a human remove the switch file." ;;
  esac
fi
# shellcheck source=/dev/null
. "$_sweep_directory/lib/jq-availability.sh" 2>/dev/null || {
  read_only_tool && exit 0
  refuse_plain "the autonomy sweep cannot load jq-availability.sh, so the protected set cannot be checked. Restore the library."
}
gaia_require_jq 'the protected set while the autonomy switch file is present (every call but a read is refused until jq is installed or a human removes the switch file)' "$payload" tool_input

# The park command is recognised by its text only to let it through; what it
# does is swept like any other call.
_sweep_tree_physical=$(cd -P -- "$_sweep_directory/../.." 2>/dev/null && pwd -P) || _sweep_tree_physical=''
PARK_SCRIPT="bash $_sweep_tree_physical/.gaia/scripts/autonomy-park.sh"
_sweep_park_pattern='"command": ?"bash [^"]*/[.]gaia/scripts/autonomy-park[.]sh '

# load <file> <function>: source a library; when it will not load, let a read
# and the park command through and refuse everything else.
load() {
  # shellcheck source=/dev/null
  [ -f "$1" ] && . "$1" 2>/dev/null
  type "$2" >/dev/null 2>&1 && return 0
  read_only_tool && exit 0
  [[ "$payload" =~ $_sweep_park_pattern ]] && exit 0
  refuse_plain "the autonomy sweep cannot load ${1##*/}, so the protected set cannot be checked. Park this run with $PARK_SCRIPT --reason question --detail '<what needs a human>', then stop."
}

load "$_sweep_directory/lib/hook-payload.sh" gaia_hook_payload_read
load "$_sweep_scripts/autonomy-lib.sh" autonomy_pending_park_file
load "$_sweep_scripts/exclusive-lock-lib.sh" gaia_exclusive_lock_take

gaia_hook_payload_read_or_refuse "$payload" 'the autonomy sweep'
cwd="$GAIA_HOOK_CWD"
case "$cwd" in /*) ;; *) cwd=$PWD ;; esac

# The session tree's root and HEAD in one call; an unborn HEAD reads the root
# alone.
OWN_HEAD=''
if tree_root=$(git -C "$cwd" rev-parse --show-toplevel HEAD 2>/dev/null); then
  OWN_HEAD=${tree_root#*$'\n'}
  tree_root=${tree_root%%$'\n'*}
else
  tree_root=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) || tree_root=''
fi
[ -n "$tree_root" ] || tree_root=$_sweep_tree_physical
tree_root=$(cd -P -- "$tree_root" 2>/dev/null && pwd -P) || tree_root=$cwd

# One resolution of the main checkout, kept for every read below: each of them
# is asked about the tree root, which the library remembers.
main_root=''
if _autonomy_main_root "$tree_root"; then
  main_root=$(cd -P -- "$AUTONOMY_MAIN_ROOT" 2>/dev/null && pwd -P) || main_root=''
fi

autonomy_active "$tree_root" || exit 0

PARK_COMMAND="$PARK_SCRIPT --reason question --detail '<one line: what needs a human, and the command and step to resume from>' --root $tree_root"
PARK_INSTRUCTION="Park this run: $PARK_COMMAND (add --pr <n> when the branch has a pull request), then stop. If it reports that a park is already pending, end this task and say in your final message what needs a human. Until the run is parked, every call but Read, Grep, Glob and the park command is refused."

# respond <reason>: the refusal in the form the event takes.
respond() {
  local reason="Unattended run (the autonomy switch is live): $1"
  case "$GAIA_HOOK_EVENT" in
    PreToolUse)
      jq -n --arg reason "$reason" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $reason}}'
      ;;
    SessionStart)
      jq -n --arg reason "$reason" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $reason}}'
      ;;
    *)
      jq -n --arg reason "$reason" '{decision: "block", reason: $reason}'
      ;;
  esac
  exit 0
}

pending_file=$(autonomy_pending_park_file "$tree_root" 2>/dev/null) || pending_file=''

# hold: write the tree's pending-park marker; the refusal goes out whether or
# not it lands.
hold() {
  [ -n "$pending_file" ] || return 0
  mkdir -p "${pending_file%/*}" 2>/dev/null &&
    jq -nc --arg reason "$1" '{time: (now | floor | todate), reason: $reason}' >"$pending_file" 2>/dev/null
  return 0
}

unverified() {
  hold "unverified: $1"
  respond "the sweep cannot verify the protected set ($1), so this call is refused. $PARK_INSTRUCTION"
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
    globs=$(<"$SPECS_CACHE")
  else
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

# specs_cache_write: keep the expanded set for the rest of the epoch.
specs_cache_write() {
  [ ! -f "$SPECS_CACHE" ] || return 0
  local line output=''
  for line in ${SPECS[@]+"${SPECS[@]}"}; do output="$output${line#:(glob)}"$'\n'; done
  printf '%s' "$output" >"$SPECS_CACHE.$$" && mv -f "$SPECS_CACHE.$$" "$SPECS_CACHE"
  return 0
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
    [ "$attempt" -lt 50 ] || return 1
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

# baseline_write <tree> <file> [fresh]: record the tree's HEAD, the time and
# every dirty, untracked or ignored protected path (none when fresh).
baseline_write() {
  local tree="$1" file="$2" head record path state stream=''
  head=$(git -C "$tree" rev-parse -q --verify HEAD) || head=''
  if [ -z "${3-}" ]; then
    while IFS= read -r -d '' record; do
      [ "$record" != "$SWEEP_LIST_END" ] || break
      path=${record:3}
      state=$(file_state "$tree" "$path" -w) || return 1
      stream="$stream$path"$'\t'"$state"$'\n'
    done < <(git -C "$tree" status --porcelain=v1 -z --untracked-files=all --no-renames -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
    [ "${record-}" = "$SWEEP_LIST_END" ] || return 1
    while IFS= read -r -d '' path; do
      [ "$path" != "$SWEEP_LIST_END" ] || break
      state=$(file_state "$tree" "$path" -w) || return 1
      stream="$stream$path"$'\t'"$state"$'\n'
    done < <(git -C "$tree" ls-files -z --others --ignored --exclude-standard -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
    [ "$path" = "$SWEEP_LIST_END" ] || return 1
  fi
  jq -n --arg head "$head" --arg stream "$stream" '{
      head: $head,
      time: (now | floor),
      paths: ($stream | split("\n") | map(select(length > 0) | split("\t") | {key: .[0], value: (.[1] | split(" ") | {blob: .[0], mode: .[1]})}) | from_entries)
    }' >"$file" 2>/dev/null
}

EPOCH_DIRECTORY=''
# epoch_locate: set EPOCH_DIRECTORY from the switch file's content.
epoch_locate() {
  local switch epoch
  switch=$(autonomy_file "$tree_root") || return 1
  # The content itself names the epoch, spelled file-name safe: the switch is
  # a short fixed-shape object (autonomy-lib.sh), and no hash fork is needed.
  epoch=$(<"$switch") || return 1
  epoch=${epoch//[^A-Za-z0-9]/_}
  [ -n "$epoch" ] || return 1
  EPOCH_DIRECTORY="$main_root/.gaia/local/protected/autonomy-baseline/$epoch"
}

baseline_ensure() {
  local base="${EPOCH_DIRECTORY%/*}" building tree directory line key
  [ -d "$EPOCH_DIRECTORY" ] && { specs_cache_write; return 0; }
  lock_take || return 1
  if [ ! -d "$EPOCH_DIRECTORY" ]; then
    building="$base/.building-$$"
    { rm -rf "$building" && mkdir -p "$building"; } || { lock_release; return 1; }
    while IFS= read -r line; do
      case "$line" in worktree\ *) ;; *) continue ;; esac
      tree=${line#worktree }
      [ -d "$tree" ] || continue
      key=$(autonomy_tree_key "$tree") || { rm -rf "$building"; lock_release; return 1; }
      baseline_write "$tree" "$building/$key.json" || { rm -rf "$building"; lock_release; return 1; }
      printf '%s\n' "$key" >>"$building/trees"
    done < <(git -C "$main_root" worktree list --porcelain)
    mv "$building" "$EPOCH_DIRECTORY" || { rm -rf "$building"; lock_release; return 1; }
    for directory in "$base"/*; do
      [ "$directory" = "$EPOCH_DIRECTORY" ] || rm -rf "$directory"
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
  baseline_ensure || { PREPARE_FAILURE="the baseline cannot be recorded"; return 1; }
}

# baseline_file <tree>: print the tree's baseline, recording a tree first seen
# in this epoch at its HEAD with nothing dirty. A tree the epoch recorded at
# its start (the `trees` index) whose file is gone cannot be verified.
baseline_file() {
  local key file
  key=$(autonomy_tree_key "$1") || return 1
  file="$EPOCH_DIRECTORY/$key.json"
  if [ ! -f "$file" ]; then
    [ -f "$EPOCH_DIRECTORY/trees" ] || return 1
    ! grep -qxF -- "$key" "$EPOCH_DIRECTORY/trees" || return 1
    lock_take || return 1
    [ -f "$file" ] || baseline_write "$1" "$file" fresh || { lock_release; return 1; }
    lock_release
  fi
  printf '%s\n' "$file"
}

# operation_in_progress <tree>: rc 0 when a merge, rebase, cherry-pick or
# revert is in progress there.
operation_in_progress() {
  local head
  for head in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
    git -C "$1" rev-parse -q --verify "$head" >/dev/null 2>&1 && return 0
  done
  return 1
}

# commits_explained <tree> <base head> <head> <base time> <path>: rc 0 when
# every commit in between that touches the path is on the remote default
# branch or was authored before the baseline; 1 when one is not; 2 on error.
commits_explained() {
  local default dates date
  default=$(git -C "$1" rev-parse -q --verify refs/remotes/origin/HEAD 2>/dev/null) || default=''
  if [ -n "$default" ]; then
    dates=$(git -C "$1" log --format=%at "$2..$3" --not "$default" -- "$5" 2>/dev/null) || return 2
  else
    dates=$(git -C "$1" log --format=%at "$2..$3" -- "$5" 2>/dev/null) || return 2
  fi
  for date in $dates; do
    [ "$date" -lt "$4" ] || return 1
  done
  return 0
}

VIOLATIONS=''
CONFLICTED=''

# restore <tree> <path> <trusted blob> <trusted mode> <current blob>: save the
# current content, put the trusted content back, log it.
restore() {
  local tree="$1" path="$2" blob="$3" mode="$4" file="$1/$2" saved restored branch
  case "$5" in
    -) saved=deleted ;;
    dir) saved='' ;;
    *) saved=$(file_state "$tree" "$path" -w) || return 1; saved=${saved%% *} ;;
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
  branch=$(git -C "$tree" branch --show-current 2>/dev/null) || branch=''
  autonomy_log_decision "$GAIA_HOOK_SESSION_ID" "$branch" "Protected change restored" "$tree/$path saved $saved restored $restored" "$tree_root" || true
  if [ "$saved" = deleted ]; then
    VIOLATIONS="$VIOLATIONS"$'\n'"- $tree/$path was deleted and has been restored."
  else
    VIOLATIONS="$VIOLATIONS"$'\n'"- $tree/$path: the changed content is saved as blob $saved; a human can reapply it with: git -C '$tree' cat-file blob $saved > '$tree/$path'"
  fi
}

# sweep <tree>: restore every unexplained change to the protected set there.
# rc 1 when the tree cannot be verified.
sweep() {
  local tree="$1" file base_head base_time head record code path candidates=$'\n' line
  local trusted current head_entry status conflicted='' entries
  file=$(baseline_file "$tree") || return 1
  # Line 1 the HEAD, line 2 the time, then "<path>\t<blob> <mode>" per entry.
  entries=$(jq -r '.head, (.time | tostring), (.paths | to_entries[] | "\(.key)\t\(.value.blob) \(.value.mode)")' "$file" 2>/dev/null) || return 1
  base_head=${entries%%$'\n'*}
  entries=${entries#*$'\n'}
  base_time=${entries%%$'\n'*}
  case "$entries" in *$'\n'*) entries=$'\n'"${entries#*$'\n'}"$'\n' ;; *) entries=$'\n' ;; esac
  [[ "$base_time" =~ ^[0-9]+$ ]] || return 1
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
    case "$code" in DD | AU | UD | UA | DU | AA | UU) conflicted="$conflicted"$'\n'"- $tree/$path" ;; esac
    candidates="$candidates$path"$'\n'
  done < <(git -C "$tree" status --porcelain=v1 -z --untracked-files=all --no-renames -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
  [ "${record-}" = "$SWEEP_LIST_END" ] || return 1
  if [ -n "$conflicted" ] && operation_in_progress "$tree"; then
    CONFLICTED="$CONFLICTED$conflicted"
    return 0
  fi

  while IFS= read -r -d '' path; do
    [ "$path" != "$SWEEP_LIST_END" ] || break
    case "$candidates" in *$'\n'"$path"$'\n'*) ;; *) candidates="$candidates$path"$'\n' ;; esac
  done < <(git -C "$tree" ls-files -z --others --ignored --exclude-standard -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
  [ "$path" = "$SWEEP_LIST_END" ] || return 1

  while IFS= read -r line; do
    [ -n "$line" ] || continue
    path=${line%%$'\t'*}
    case "$candidates" in *$'\n'"$path"$'\n'*) ;; *) candidates="$candidates$path"$'\n' ;; esac
  done <<<"$entries"

  if [ "$head" != "$base_head" ]; then
    [ -n "$base_head" ] && [ -n "$head" ] || return 1
    while IFS= read -r -d '' path; do
      [ "$path" != "$SWEEP_LIST_END" ] || break
      case "$candidates" in *$'\n'"$path"$'\n'*) ;; *) candidates="$candidates$path"$'\n' ;; esac
    done < <(git -C "$tree" diff --name-only -z --no-renames "$base_head" "$head" -- ${SPECS[@]+"${SPECS[@]}"} && printf '%s\0' "$SWEEP_LIST_END")
    [ "$path" = "$SWEEP_LIST_END" ] || return 1
  fi

  while IFS= read -r path; do
    [ -n "$path" ] || continue
    trusted=''
    case "$entries" in
      *$'\n'"$path"$'\t'*)
        trusted=${entries#*$'\n'"$path"$'\t'}
        trusted=${trusted%%$'\n'*}
        ;;
    esac
    if [ -z "$trusted" ]; then
      if [ -n "$base_head" ]; then trusted=$(head_state "$tree" "$base_head" "$path") || return 1; else trusted='- -'; fi
    fi
    current=$(file_state "$tree" "$path") || return 1
    [ "$current" != "$trusted" ] || continue
    if [ "$head" != "$base_head" ]; then
      head_entry=$(head_state "$tree" "$head" "$path") || return 1
      if [ "$current" = "$head_entry" ]; then
        status=0
        commits_explained "$tree" "$base_head" "$head" "$base_time" "$path" || status=$?
        [ "$status" -ne 2 ] || return 1
        [ "$status" -ne 0 ] || continue
      fi
    fi
    restore "$tree" "$path" "${trusted% *}" "${trusted#* }" "${current% *}" || return 1
  done <<<"$candidates"
  return 0
}

# report: refuse with every restore and conflict the sweeps found, or return.
report() {
  local reason=''
  if [ -n "$VIOLATIONS" ]; then
    hold "protected change restored"
    reason="a change to the protected set (.gaia/autonomy-protected-paths.json) that no commit explains was found and restored, because those files govern the harness and a change to them needs a human:$VIOLATIONS"$'\n'
  fi
  if [ -n "$CONFLICTED" ]; then
    hold "protected path conflicted"
    reason="${reason}a merge, rebase, cherry-pick or revert is in progress with these protected paths conflicted, and only a human resolves them:$CONFLICTED"$'\n'
  fi
  [ -n "$reason" ] || return 0
  respond "$reason$PARK_INSTRUCTION Do not retry the change by another tool, shell shape or path."
}

[ -n "$main_root" ] && [ -n "$tree_root" ] || unverified "the main checkout or this session's tree cannot be resolved"

case "$GAIA_HOOK_EVENT" in
  PreToolUse)
    [[ "$GAIA_HOOK_COMMAND" == "$PARK_SCRIPT "* ]] && exit 0
    if [ -n "$pending_file" ] && [ -e "$pending_file" ]; then
      read_only_tool && exit 0
      respond "a protected change was restored earlier in this run, and the run has not parked yet. $PARK_INSTRUCTION"
    fi
    prepare || unverified "$PREPARE_FAILURE"
    sweep "$tree_root" || unverified "the sweep of $tree_root failed"
    if [ "$main_root" != "$tree_root" ]; then
      sweep "$main_root" || unverified "the sweep of $main_root failed"
    fi
    report
    ;;
  PostToolUse)
    prepare || unverified "$PREPARE_FAILURE"
    sweep "$tree_root" || unverified "the sweep of $tree_root failed"
    report
    ;;
  Stop | SubagentStop)
    stop_active=$(jq -r '.stop_hook_active // false | tostring' <<<"$payload" 2>/dev/null) || stop_active=false
    prepare || { [ "$stop_active" = true ] && exit 0; unverified "$PREPARE_FAILURE"; }
    sweep "$tree_root" || { [ "$stop_active" = true ] && exit 0; unverified "the sweep of $tree_root failed"; }
    # A stop already held once ends: the marker still holds the next call.
    [ "$stop_active" != true ] || { [ -z "$VIOLATIONS$CONFLICTED" ] || hold "protected change restored"; exit 0; }
    report
    if [ -n "$pending_file" ] && [ -e "$pending_file" ]; then
      respond "a protected change was restored in this run, and the run has not parked yet. $PARK_INSTRUCTION"
    fi
    ;;
  SessionStart)
    prepare || unverified "$PREPARE_FAILURE"
    sweep "$tree_root" || unverified "the sweep of $tree_root failed"
    report
    if [ -n "$pending_file" ] && [ -e "$pending_file" ]; then
      respond "a protected change was restored in an earlier session, and the run has not parked yet. $PARK_INSTRUCTION"
    fi
    ;;
  ConfigChange)
    source=$(jq -r '.source // "" | strings' <<<"$payload" 2>/dev/null) || source=''
    case "$source" in project_settings | local_settings | skills) ;; *) exit 0 ;; esac
    prepare || unverified "$PREPARE_FAILURE"
    sweep "$tree_root" || unverified "the sweep of $tree_root failed"
    report
    respond "a change to the $source configuration is refused while the switch is live; the session keeps the configuration it started with."
    ;;
esac
exit 0
