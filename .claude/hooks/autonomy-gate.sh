#!/usr/bin/env bash
# PreToolUse hook (AskUserQuestion, Edit, Write, MultiEdit, NotebookEdit):
# while the autonomy switch is live, deny every AskUserQuestion with what to do
# instead, and deny an edit tool's write to a file that governs the harness
# itself. With the switch off it allows every call and says nothing.
#
# WHY DENY. An unattended run has nobody to answer a question, so the call
# would stall the run; a denial reaches Claude at once with the answer or the
# park command.
#
# ASKUSERQUESTION. In this order:
#   1. A question whose header is on the human-only list
#      (autonomy_human_only_header) parks with reason question, as does an
#      unreadable list.
#   2. A question with no option ending ` (Recommended)`, or more than one,
#      parks with reason question: the gate never guesses.
#   3. A recommended label whose first word is Merge, in any case, parks with
#      reason question unless the switch sets may_merge true.
#   4. Otherwise each question's one recommended label is appended to the
#      decision log (autonomy_log_decision) before the deny, which tells Claude
#      to take that label and continue. A failed append parks instead, so the
#      log never misses a decision Claude was told to take.
# A call with no readable `questions` array parks.
#
# SELF-GOVERNING EDITS. An Edit, Write or MultiEdit `file_path`, or a
# NotebookEdit `notebook_path`, is resolved physically (physical_path, so a
# symlink alias resolves to its target), made relative to the checkout holding
# it (autonomy_relative_path, then sibling_tree for a linked worktree of the
# same main checkout outside it) and matched against the whole protected set
# (autonomy_protected_globs). A match is denied with the park command, so the
# write never happens. An unreadable protected set denies every edit.
#
# This arm is a pre-deny, not the guarantee: Bash, Monitor and any path this
# match misses (a differently cased spelling on a case-insensitive filesystem)
# are judged by their effect on disk in autonomy-sweep.sh.
#
# WHO IS TOLD WHAT. The same calls are denied whoever makes them. A denial that
# would give the park command tells a sub-agent to stop and report to the agent
# that started it instead (lib/payload-agent.sh).
#
# Fail mode: once a switch file exists, a missing jq refuses every call with
# exit 2 (an AskUserQuestion included: without jq the switch cannot be read,
# and reading it as off would turn the gate off) and tells Claude to stop, not
# park; a library the gate cannot load refuses too, unless jq reads the switch
# as off. A hook that times out, crashes or prints bad output is refused by
# its registration's onFailure "block". A deny is JSON on stdout with exit 0.
#
# Bash 3.2 compatible.
set -euo pipefail

_gate_directory="${BASH_SOURCE[0]%/*}"
[ "$_gate_directory" != "${BASH_SOURCE[0]}" ] || _gate_directory=.

# Switch-off fast exit: no library, and the payload is only drained, as in
# autonomy-sweep.sh: an unread payload past the pipe buffer gives Claude Code
# an EPIPE that onFailure "block" may turn into a refused call. The tree is
# the one holding this script. Its own .gaia/local answers only when it is a
# symlink, as a linked worktree's link to the main checkout's is (a dangling
# one does not), or the tree is the main checkout (`.git` a directory); any
# other tree takes the resolver below.
_gate_root="$_gate_directory/../.."
_gate_switch="$_gate_root/.gaia/local/protected/autonomy.json"

# switch_cannot_be_live <file>: rc 0 when its bytes cannot read as a live
# switch (autonomy-lib.sh reads them properly). A backslash could spell a key,
# a second expires_at could be the one jq keeps, and with jq missing a present
# file refuses, so none of them counts. expires_at is ISO-8601 UTC, so its
# digits compare as one number; `date` forks only for a file that may be live.
# The same check sits in autonomy-sweep.sh and autonomy-session-start.sh: a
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

_gate_trusted=false
# -d follows the link, so a dangling one is not trusted.
if [ -d "$_gate_root/.gaia/local" ] && { [ -L "$_gate_root/.gaia/local" ] || [ -d "$_gate_root/.git" ]; }; then
  _gate_trusted=true
  if [ ! -e "$_gate_switch" ] || switch_cannot_be_live "$_gate_switch"; then
    cat >/dev/null 2>&1
    exit 0
  fi
fi

payload=$(cat)

_gate_scripts="$_gate_directory/../../.gaia/scripts"

# refuse_unloadable <file>: the fail-loud refusal, skipped when jq reads the
# known switch file as off, so a broken library cannot hold a run whose switch
# expired. What jq reads as off here autonomy-lib.sh reads as off too.
refuse_unloadable() {
  if [ -n "$_gate_switch" ] && command -v jq >/dev/null 2>&1; then
    jq -e '.enabled == true and ((.expires_at | strings | fromdateiso8601?) // 0) > now' "$_gate_switch" >/dev/null 2>&1 || exit 0
  fi
  printf 'BLOCKED: autonomy-gate.sh cannot load %s, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' "${1##*/}" >&2
  exit 2
}

# load <file> <function>: source a library, refusing loudly when it is gone.
load() {
  set +e
  # shellcheck source=/dev/null
  [ -f "$1" ] && . "$1" 2>/dev/null
  set -e
  type "$2" >/dev/null 2>&1 || refuse_unloadable "$1"
}

# Any other tree finds the switch through the main checkout, whatever its own
# .gaia/local holds: autonomy-lib.sh reads the main checkout's. Until it is
# found no switch file is known, so a library that will not load refuses.
if [ "$_gate_trusted" != true ]; then
  _gate_switch=''
  load "$_gate_scripts/main-root-lib.sh" gaia_resolve_main_root
  _gate_main=$(gaia_resolve_main_root "$_gate_root" 2>/dev/null) || exit 0
  [ -n "$_gate_main" ] && [ -e "$_gate_main/.gaia/local/protected/autonomy.json" ] || exit 0
  _gate_switch="$_gate_main/.gaia/local/protected/autonomy.json"
  ! switch_cannot_be_live "$_gate_switch" || exit 0
fi

# No park offered: the sweep refuses the park call and autonomy-park.sh needs jq.
if ! command -v jq >/dev/null 2>&1; then
  printf 'BLOCKED: unattended run (the autonomy switch is live): jq is not on PATH, so this call cannot be checked and the run cannot be parked. Do not park or retry: leave this step undone, say in your final message that jq must be installed or a human must remove the switch file, and stop.\n' >&2
  exit 2
fi
load "$_gate_directory/lib/jq-availability.sh" gaia_require_jq
gaia_require_jq 'the autonomy gate while the autonomy switch file is present (install jq, or have a human remove the switch file)' "$payload" tool_input
load "$_gate_directory/lib/hook-payload.sh" gaia_hook_payload_read
load "$_gate_scripts/main-root-lib.sh" gaia_resolve_main_root

# Bash runs a sourced file up to its first syntax error, so a conflict hunk
# late in the library still defines the early functions: loaded means every
# function the gate calls, or the edit arm fails open on a half-loaded library.
set +e
# shellcheck source=/dev/null
[ -f "$_gate_scripts/autonomy-lib.sh" ] && . "$_gate_scripts/autonomy-lib.sh" 2>/dev/null
set -e
for _gate_function in autonomy_active autonomy_field autonomy_log_decision \
  autonomy_human_only_header autonomy_protected_globs autonomy_relative_path \
  autonomy_protected_match; do
  type "$_gate_function" >/dev/null 2>&1 || refuse_unloadable "$_gate_scripts/autonomy-lib.sh"
done

# An empty payload names nothing to guard; one the reader cannot read is
# refused, since it may name a protected write.
gaia_hook_payload_read_or_refuse "$payload" 'the autonomy gate'
cwd="$GAIA_HOOK_CWD"
case "$cwd" in /*) ;; *) cwd=$PWD ;; esac

autonomy_active "$cwd" || exit 0

# The protected set's data file and the package registry it joins are read
# from the tree this hook runs from, so both halves come from one checkout.
_gate_tree=$(cd -P -- "$_gate_directory/../.." 2>/dev/null && pwd -P) || _gate_tree=''

deny() {
  jq -n --arg reason "Unattended run (the autonomy switch is live): $1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }'
  exit 0
}

# from_subagent: rc 0 when a sub-agent made this call. With the library gone or
# broken the caller reads as the main thread.
from_subagent() {
  # Under bash 3.2 a syntax error in a sourced file ends an errexit shell.
  set +e
  # shellcheck source=lib/payload-agent.sh
  [ -f "$_gate_directory/lib/payload-agent.sh" ] && . "$_gate_directory/lib/payload-agent.sh" 2>/dev/null
  set -e
  type gaia_payload_from_subagent >/dev/null 2>&1 && gaia_payload_from_subagent "$payload"
}

# park_question <why>: deny; the main thread is given the park command, a
# sub-agent is told to report to the agent that started it.
park_question() {
  if from_subagent; then deny "$1 $GAIA_SUBAGENT_REPORT"; fi
  deny "$1 Park this run: $PARK_QUESTION (add --pr <n> when the branch has a pull request), then stop. If it reports that a park is already pending, leave this step undone, say in your final message what needs a human, and end this task. Do not ask it again or work around it."
}

main_root=$(gaia_resolve_main_root "$cwd" 2>/dev/null) || main_root=''
[ -z "$main_root" ] || main_root=$(cd -P -- "$main_root" 2>/dev/null && pwd -P) || main_root=''
tree_root=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) || tree_root=''
[ -z "$tree_root" ] || tree_root=$(cd -P -- "$tree_root" 2>/dev/null && pwd -P) || tree_root=''

# The park command names the script by absolute path and parks the session's
# own tree, so it runs from any working directory.
PARK_SCRIPT="bash $(printf '%q' "$_gate_tree/.gaia/scripts/autonomy-park.sh")"
PARK_ROOT="--root $(printf '%q' "${tree_root:-$cwd}")"
PARK_QUESTION="$PARK_SCRIPT --reason question --detail '<one line: what needs a human, and the command and step to resume from>' $PARK_ROOT"

ask_gate() {
  local tool_input questions count index header recommended labels='' branch
  tool_input=$(jq -c '.tool_input' <<<"$payload" 2>/dev/null) || tool_input=null

  questions=$(jq -c 'if (.questions | type) == "array" and (.questions | length) > 0 then .questions else empty end' <<<"$tool_input" 2>/dev/null) || questions=''
  [ -n "$questions" ] || park_question "the call carries no readable question."
  count=$(jq 'length' <<<"$questions")

  index=0
  while [ "$index" -lt "$count" ]; do
    header=$(jq -r --argjson i "$index" '.[$i].header // "" | strings' <<<"$questions")
    local status=0
    autonomy_human_only_header "$header" || status=$?
    case "$status" in
      0) park_question "the question '$header' is on the human-only list, so only a human answers it." ;;
      1) ;;
      *) park_question "the human-only header list cannot be read, so no question can be answered unattended." ;;
    esac
    recommended=$(jq -r --argjson i "$index" '[.[$i].options // [] | .[]? | .label? | strings | select(endswith(" (Recommended)"))] | if length == 1 then .[0] else empty end' <<<"$questions")
    [ -n "$recommended" ] || park_question "the question '$header' does not mark exactly one option (Recommended), and the gate never guesses."
    # A merge is the human's to allow: with may_merge not true, a recommended
    # label that leads to a merge parks instead of being taken.
    if [[ "$recommended" =~ ^[Mm][Ee][Rr][Gg][Ee]([^[:alnum:]]|$) ]] && [ "$(autonomy_field may_merge "$cwd" 2>/dev/null || true)" != true ]; then
      park_question "the question '$header' recommends a merge and the switch has may_merge false, so only a human allows the merge."
    fi
    labels="$labels$header"$'\t'"$recommended"$'\n'
    index=$((index + 1))
  done

  branch=$(git -C "$cwd" branch --show-current 2>/dev/null) || branch=''
  local take='' label
  while IFS=$'\t' read -r header label; do
    [ -n "$label" ] || continue
    autonomy_log_decision "$GAIA_HOOK_SESSION_ID" "$branch" "$header" "$label" "$cwd" ||
      park_question "the decision log could not be written, so the choice cannot be recorded."
    take="$take '$label' for '$header';"
  done <<<"$labels"
  deny "this question was shown to nobody. Take${take%;} and continue as if it had been selected. The choice is in the decision log."
}

# sibling_tree <physical path>: print the root of the linked worktree holding
# the path when that worktree belongs to this main checkout, else nothing.
sibling_tree() {
  local directory="${1%/*}" root
  while [ -n "$directory" ] && [ ! -d "$directory" ]; do directory="${directory%/*}"; done
  [ -n "$directory" ] || return 0
  [ "$(gaia_resolve_main_root "$directory" 2>/dev/null)" = "$main_root" ] || return 0
  root=$(git -C "$directory" rev-parse --show-toplevel 2>/dev/null) || return 0
  cd -P -- "$root" 2>/dev/null && pwd -P
}

# edit_gate <path>: deny with the park command when the path resolves into the
# protected set. With no main checkout resolved every path is denied.
edit_gate() {
  local resolved relative globs
  [ -n "$main_root" ] || park_question "the main checkout cannot be resolved, so no edit is allowed unattended."
  resolved=$(physical_path "$1" "$cwd")
  relative=$(autonomy_relative_path "$resolved" "$main_root" "$tree_root" ||
    autonomy_relative_path "$resolved" "$main_root" "$(sibling_tree "$resolved")") || return 0
  globs=$(autonomy_protected_globs "$_gate_tree" 2>/dev/null) || globs=''
  [ -n "$globs" ] ||
    park_question "the protected set (.gaia/autonomy-protected-paths.json) cannot be read, so no write is allowed unattended."
  autonomy_protected_match "$relative" "$globs" || return 0
  park_question "$relative governs the harness itself (the protected set in .gaia/autonomy-protected-paths.json), so a change to it needs a human. Do not retry it by another tool, shell shape or path spelling."
}

case "$GAIA_HOOK_TOOL_NAME" in
  AskUserQuestion)
    ask_gate
    ;;
  Edit | Write | MultiEdit | NotebookEdit)
    load "$_gate_directory/lib/audit-loop-write-scan.sh" physical_path
    if [ "$GAIA_HOOK_TOOL_NAME" = NotebookEdit ]; then
      target=$(printf '%s' "$payload" | jq -r '.tool_input["notebook_path"] // "" | strings' 2>/dev/null) ||
        deny "the gate could not read this NotebookEdit call's notebook_path, so it is refused. Retry the call; if it is refused again, stop and report it."
    else
      target=$GAIA_HOOK_FILE_PATH
    fi
    [ -z "$target" ] || edit_gate "$target"
    ;;
esac
exit 0
