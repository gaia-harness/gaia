#!/usr/bin/env bash
# PreToolUse hook (AskUserQuestion, Edit, Write, MultiEdit, NotebookEdit,
# Bash, Monitor): while the autonomy switch is live, deny every
# AskUserQuestion with what to do instead, and deny every write to a file that
# governs the harness itself. With the switch off it allows every call and
# says nothing, except as Fail mode says.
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
# SELF-GOVERNING EDITS. Edit, Write, MultiEdit (`file_path`), NotebookEdit
# (`notebook_path`) and a Bash or Monitor command that writes a path in the
# protected set (autonomy_protected_globs) are denied with the park command.
# A Bash or Monitor command stopped at a cap (autonomy-assignments.sh) in which
# no reading finds a protected write is denied with a retry by Edit or Write
# instead (deny_unverified).
# Each path is resolved physically (physical_path), then made relative to the
# checkout holding it (autonomy_relative_path, then sibling_tree for a linked
# worktree of the same main checkout outside it), so every linked worktree's
# copy of a protected file is protected too. A Bash or Monitor command
# lib/autonomy-clearance.sh clears (no write in its text, and none an expansion
# can assemble) skips the reading below; any other is read one
# statement at a time (lib/autonomy-statements.sh), each with the scan
# block-audit-loop-write.sh uses (a redirect into the path, or a write verb
# or a command word it cannot name (scan_has_write_verb) in the statement naming it;
# on an unsound reading, any write spelling), and whole with
# lib/bash-write-target.sh. A statement that only
# reads or quotes a protected path passes beside a write elsewhere on the line.
# An unreadable protected set denies every write this arm reads.
#
# HONEST LIMITS. The Bash arm inherits both parsers' limits (their headers name
# them): a path in a variable not set by a plain assignment earlier in the
# same command, a path built by command substitution (`$(...)` or backticks),
# reached by a `cd` and a relative
# name, or written through `eval` or an interpreter script passes. So does a
# path named through a `${NAME}` followed by a name character (`${P}hooks/h.sh`)
# or any other `${...}` form (`${P%/}/h.sh`) when the variable's value is not
# protected and is not a directory whose every entry is protected (such as
# `.claude/hooks`). So
# does a path one statement reads into a file another statement's writer reads,
# as it would across two calls. A line the statement reading cannot split (its
# header names the shapes), or one past an expansion cap, is read whole, its
# assignment values and the words naming them included, so a read beside a
# write there is still denied; once that reading passes its own caps, a command
# that writes anything is denied, the over-deny being the safe side. A word is considered only when its spelling, or a path its
# glob or brace expands to from the session's working directory
# (protected_glob), names one of the guarded spellings (lib/autonomy-guarded-spellings.sh), or is a glob or brace word the gate cannot expand, so a symlink alias to a protected file passes on every arm. The spellings match case-sensitively, so on a case-insensitive filesystem a differently cased spelling of a protected path (`claude.local.md`) passes on every arm. A `git checkout
# <ref> -- <file>`, `git restore` or `git apply` that rewrites a protected file
# carries no redirect and no write verb, so it passes too. A `cp` or `mv` that only reads a protected path is denied: the verb is
# armed and the direction is not parsed, the over-deny being the safe side.
#
# Fail mode: a spellings library (lib/autonomy-guarded-spellings.sh) the gate
# cannot load refuses every call with exit 2, switch off and ordinary calls
# included, because the raw pre-filter cannot run without it. Any other library
# the gate cannot load refuses with exit 2 only a call the pre-filter admits,
# and an arm's own library only while the switch is live. The one exception,
# for any library this hook sources, is a merge, rebase, cherry-pick or revert
# that conflicts in it, where allow_library_conflict_repair or load_autonomy_library allows a fixed
# repair set. A missing jq refuses
# a call whose tool_input names a guarded spelling, and an AskUserQuestion
# unless the switch file is absent. A
# Bash or Monitor scan that fails or outruns AUTONOMY_GATE_SCAN_DEADLINE_SECONDS
# is denied with deny_unverified. A hook that still times out, crashes or
# prints bad output is refused by its registration's onFailure "block". A deny
# is JSON on stdout with exit 0.
#
# Bash 3.2 compatible.
set -euo pipefail

payload=$(cat)

_gate_directory="${BASH_SOURCE[0]%/*}"
[ "$_gate_directory" != "${BASH_SOURCE[0]}" ] || _gate_directory=.

# Raw pre-filter, before any fork: every call this hook can bind names the
# AskUserQuestion tool or, in its tool_input, one of the spellings is_protected
# arms on (the harness writes `/` unescaped, though JSON allows `\/`), so the
# ordinary Bash call stops here. A Bash or Monitor command that may assemble one
# from a plain assignment (gaia_autonomy_may_assemble_guarded_spelling) or
# expand one from a glob or brace word (gaia_autonomy_may_glob) goes on to the
# Bash arm too. The spellings are matched against the payload
# from the tool_input key on, because the fields before it (transcript_path,
# cwd) are paths under `.claude/` on every call; a payload without the key is
# matched whole. With the spellings' library unloadable the pre-filter is
# skipped rather than allowing, so the load below refuses the call.
_gate_region=${payload#*\"tool_input\"}
set +e
# shellcheck source=/dev/null
[ -f "$_gate_directory/lib/autonomy-guarded-spellings.sh" ] && . "$_gate_directory/lib/autonomy-guarded-spellings.sh" 2>/dev/null
set -e
case "$payload" in
  *AskUserQuestion*) ;;
  *)
    if type gaia_autonomy_names_guarded_spelling >/dev/null 2>&1 &&
      ! gaia_autonomy_names_guarded_spelling "$_gate_region" &&
      ! { [[ "$payload" =~ \"tool_name\":\ ?\"(Bash|Monitor)\" ]] &&
        { gaia_autonomy_may_assemble_guarded_spelling "$_gate_region" ||
          gaia_autonomy_may_glob "$_gate_region"; }; }; then
      exit 0
    fi
    ;;
esac

_gate_scripts="$_gate_directory/../../.gaia/scripts"
# The protected set's data file and the package registry it joins are read
# from the tree this hook runs from, so both halves come from one checkout.
_gate_tree=$(cd -P -- "$_gate_directory/../.." 2>/dev/null && pwd -P) || _gate_tree=''

# load <file> <function>: source a library, refusing loudly when it is gone.
load() {
  set +e
  # shellcheck source=/dev/null
  [ -f "$1" ] && . "$1" 2>/dev/null
  set -e
  type "$2" >/dev/null 2>&1 && return 0
  local cwd_pattern='"cwd": ?"([^"\\]+)"' operation='' library
  library=$(grep -F "/${1##*/}" <<<"$_gate_conflict_libraries") || library=''
  if [ -n "$library" ] && [[ "$payload" =~ $cwd_pattern ]]; then operation=$(operation_in_progress "${BASH_REMATCH[1]}"); fi
  refuse_unloadable "$1" "$operation" "$library"
}

# operation_in_progress <tree>: print the merge, rebase, cherry-pick or revert
# in progress in the tree, nothing when none is.
operation_in_progress() {
  local candidate
  for candidate in merge:MERGE_HEAD rebase:REBASE_HEAD cherry-pick:CHERRY_PICK_HEAD revert:REVERT_HEAD; do
    ! git -C "$1" rev-parse -q --verify "${candidate#*:}" >/dev/null 2>&1 || { printf '%s' "${candidate%%:*}"; return 0; }
  done
}

# refuse_unloadable <file> <operation> <library>: the fail-loud refusal; when
# an operation is in progress it names the repair commands the repair arms allow.
refuse_unloadable() {
  printf 'BLOCKED: autonomy-gate.sh cannot load %s, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.' "${1##*/}" >&2
  [ -z "$2" ] || printf ' A %s is in progress: from the tree root run exactly one of: git %s --abort, git checkout --ours|--theirs -- %s, git restore --ours|--theirs -- %s. Choosing a side drops the other side'"'"'s changes to the library: re-apply them once it loads, before git add.' "$2" "$2" "$3" "$3" >&2
  printf '\n' >&2
  exit 2
}

# Every library the hook sources before it can gate a call, relative to a tree
# root. A conflict in one leaves a library that cannot load, and every repair
# route is itself a gated call, so allow_library_conflict_repair reads the
# payload with none of them. autonomy-lib.sh has its own repair arm below.
_gate_conflict_libraries='
.claude/hooks/lib/autonomy-guarded-spellings.sh
.claude/hooks/lib/jq-availability.sh
.claude/hooks/lib/hook-payload.sh
.claude/hooks/lib/safe-read.sh
.claude/hooks/lib/write-programs.sh
.claude/hooks/lib/audit-loop-write-scan.sh
.claude/hooks/lib/bash-write-target.sh
.claude/hooks/lib/autonomy-statements.sh
.claude/hooks/lib/autonomy-assignments.sh
.claude/hooks/lib/autonomy-clearance.sh
.gaia/scripts/main-root-lib.sh
'

# allow_library_conflict_repair: exit 0 when the call is exactly the repair of a
# merge, rebase, cherry-pick or revert that conflicts in a library above: its
# own `--abort`, or a `checkout|restore [--ours|--theirs] -- <path>` of one
# unmerged library path. A spelling with a quote, a backslash or any other word
# falls through to the ordinary load. The operation is looked up in the tree
# `git -C <path>` names, else the session's cwd.
allow_library_conflict_repair() {
  local cwd_pattern='"cwd": ?"([^"\\]+)"' command_pattern='"command": ?"([^"\\]+)"'
  local tool_pattern='"tool_name": ?"Bash"'
  local abort_pattern='^git( -C ([A-Za-z0-9_./+@:-]+))? (merge|rebase|cherry-pick|revert) --abort$'
  local pick_pattern='^git( -C ([A-Za-z0-9_./+@:-]+))? (checkout|restore) (--ours |--theirs )?-- ([A-Za-z0-9_./+-]+)$'
  local directory='' verb='' file='' command_line target operation='' unmerged_path found=0
  [[ "$payload" =~ $tool_pattern ]] || return 0
  [[ "$payload" =~ $cwd_pattern ]] || return 0
  target=${BASH_REMATCH[1]}
  [[ "$payload" =~ $command_pattern ]] || return 0
  command_line=${BASH_REMATCH[1]}
  case "$target" in /*) ;; *) return 0 ;; esac
  if [[ "$command_line" =~ $abort_pattern ]]; then
    directory=${BASH_REMATCH[2]}
    verb=${BASH_REMATCH[3]}
  elif [[ "$command_line" =~ $pick_pattern ]]; then
    directory=${BASH_REMATCH[2]}
    file=${BASH_REMATCH[5]}
  else
    return 0
  fi
  case "$directory" in '') ;; /*) target=$directory ;; *) target=$target/$directory ;; esac
  operation=$(operation_in_progress "$target")
  [ -n "$operation" ] || return 0
  # A path in the command is relative to the directory git runs in, so only a
  # tree root names a library path unambiguously.
  [ -z "$file" ] || [ -z "$(git -C "$target" rev-parse --show-prefix 2>/dev/null)" ] || return 0
  [ -n "$file" ] || [ "$verb" = "$operation" ] || return 0
  while IFS=$'\t' read -r -d '' _ unmerged_path; do
    case $'\n'"$_gate_conflict_libraries" in *$'\n'"$unmerged_path"$'\n'*) ;; *) continue ;; esac
    if [ -z "$file" ] || [ "$unmerged_path" = "$file" ]; then found=1; fi
  done < <(git -C "$target" ls-files -u -z 2>/dev/null)
  [ "$found" -eq 1 ] || return 0
  exit 0
}
allow_library_conflict_repair

load "$_gate_directory/lib/autonomy-guarded-spellings.sh" gaia_autonomy_names_guarded_spelling
load "$_gate_directory/lib/jq-availability.sh" gaia_require_jq
# With jq absent the switch cannot be read, and neither can the park script
# run, so an AskUserQuestion is refused whenever the switch file may exist: a
# live switch means nobody is there to answer. The file's path comes from
# autonomy_file, the switch reader's own resolver, for the payload's cwd; a
# cwd the pattern cannot read, or a path it cannot resolve, may hold one. No
# file means the switch is off, and the question goes to the human.
if ! command -v jq >/dev/null 2>&1 && [[ "$payload" =~ \"tool_name\"[[:space:]]*:[[:space:]]*\"AskUserQuestion\" ]]; then
  load "$_gate_scripts/autonomy-lib.sh" autonomy_file
  _gate_cwd_pattern='"cwd"[[:space:]]*:[[:space:]]*"([^"\\]+)"'
  _gate_switch_file=''
  if [[ "$payload" =~ $_gate_cwd_pattern ]]; then
    _gate_switch_file=$(autonomy_file "${BASH_REMATCH[1]}" 2>/dev/null) || _gate_switch_file=''
  fi
  if [ -z "$_gate_switch_file" ] || [ -e "$_gate_switch_file" ] || [ -L "$_gate_switch_file" ]; then
    printf 'BLOCKED: jq is not on PATH, so the autonomy gate cannot read the autonomy switch, and an unattended run has nobody to answer this question. Do not ask it again or work around it: leave this step undone, say in your final message that jq must be installed and what needs a human, and end this task. Installing jq clears this.\n' >&2
    exit 2
  fi
fi
gaia_require_jq 'the autonomy gate' "$payload" tool_input ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"}
load "$_gate_directory/lib/hook-payload.sh" gaia_hook_payload_read
load "$_gate_scripts/main-root-lib.sh" gaia_resolve_main_root
# A merge, rebase, cherry-pick or revert that conflicts in autonomy-lib.sh leaves
# the library unparseable, and every repair route is itself a gated call, so a
# refusal would be permanent. In that one state (such an operation in progress
# and the library unloadable) exactly the commands below pass; widening the set
# opens the gate. The pattern admits only an optional `git -C <path>` prefix and
# these fixed words, so no shell metacharacter can ride along. A call the raw
# pre-filter lets go never reaches this check.
# Bash runs a sourced file up to its first syntax error, so a conflict hunk
# late in the library still defines the early functions: loadable means every
# function the gate calls, or the protected-write arm fails open on a
# half-loaded library.
library_is_loaded() {
  local function_name
  for function_name in autonomy_active autonomy_field autonomy_log_decision \
    autonomy_human_only_header autonomy_protected_globs autonomy_relative_path \
    autonomy_protected_match; do
    type "$function_name" >/dev/null 2>&1 || return 1
  done
}

load_autonomy_library() {
  set +e
  # shellcheck source=/dev/null
  [ -f "$1" ] && . "$1" 2>/dev/null
  set -e
  ! library_is_loaded || return 0
  local operation='' library=".gaia/scripts/${1##*/}" pattern
  if gaia_hook_payload_read "$payload" && [ "$GAIA_HOOK_TOOL_NAME" = Bash ]; then
    operation=$(operation_in_progress "$GAIA_HOOK_CWD")
    if [ -n "$operation" ]; then
      pattern="^git( -C [A-Za-z0-9_./+@:-]+)? ($operation --abort|(checkout|restore) (--ours |--theirs )?-- ${library//./\\.})\$"
      if [[ "$GAIA_HOOK_COMMAND" =~ $pattern ]]; then
        exit 0
      fi
    fi
  fi
  refuse_unloadable "$1" "$operation" "$library"
}

load_autonomy_library "$_gate_scripts/autonomy-lib.sh"

# An empty payload names nothing to guard; one the reader cannot read is
# refused, since it may name a protected write.
gaia_hook_payload_read_or_refuse "$payload" 'the autonomy gate'
cwd="$GAIA_HOOK_CWD"
case "$cwd" in /*) ;; *) cwd=$PWD ;; esac

autonomy_active "$cwd" || exit 0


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

park_question() {
  deny "$1 Park this run: $PARK_QUESTION (add --pr <n> when the branch has a pull request), then stop. If it reports there is no branch to park (a detached HEAD) or that a park is already pending, leave this step undone, say in your final message what needs a human, and end this task. Do not ask it again or work around it."
}

main_root=$(gaia_resolve_main_root "$cwd" 2>/dev/null) || main_root=''
[ -z "$main_root" ] || main_root=$(cd -P -- "$main_root" 2>/dev/null && pwd -P) || main_root=''
tree_root=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) || tree_root=''
[ -z "$tree_root" ] || tree_root=$(cd -P -- "$tree_root" 2>/dev/null && pwd -P) || tree_root=''

# The park command names the script by absolute path and parks the session's
# own tree, so it runs from any working directory.
PARK_SCRIPT="bash $_gate_tree/.gaia/scripts/autonomy-park.sh"
PARK_ROOT="--root ${tree_root:-$cwd}"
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

PROTECTED_GLOBS=''
protected_globs() {
  [ -z "$PROTECTED_GLOBS" ] || return 0
  PROTECTED_GLOBS=$(autonomy_protected_globs "$_gate_tree" 2>/dev/null) || PROTECTED_GLOBS=''
  [ -n "$PROTECTED_GLOBS" ] ||
    park_question "the protected set (.gaia/autonomy-protected-paths.json) cannot be read, so no write is allowed unattended."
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

# is_protected <word>: rc 0 when the word, a path, resolves into the protected
# set, or carries a protected spelling when no main checkout resolves (fail
# closed). A word holding `*`, `?`, `[` or `{` once its quotes and backslashes
# are removed is resolved by protected_glob first, unless the statement gate set
# _GAIA_AUTONOMY_WORDS_LITERAL because the shell reads every glob character in
# that statement quoted. Called by name from gaia_bash_command_writes_target too.
# shellcheck disable=SC2329 # invoked by name through gaia_autonomy_bash_gate
is_protected() {
  local word plain
  word=$(gaia_write_target_strip_quotes "${1-}")
  plain=${word//[\'\"\\]/}
  if [ "${_GAIA_AUTONOMY_WORDS_LITERAL:-0}" -ne 1 ]; then
    case "$plain" in
      *[\*\?\[\{]*) ! protected_glob "$plain" || return 0 ;;
    esac
  fi
  is_protected_path "$word"
}

# protected_glob <word>: rc 0 when a path the word can expand to, from the
# session's working directory, is protected, or when the word cannot be
# expanded here. Bash's dotglob, globstar and no globskipdots make the
# expansion a superset of bash's and zsh's defaults. Brace groups are expanded
# here, never by eval, which would run the word: a group holding a `,` becomes
# one pattern per alternative, a `..` sequence widens to `*` (its members are
# letters or digits), and any other group is the literal text the shell leaves
# it. Past _PROTECTED_GLOB_MAXIMUM_PATTERNS patterns, a `(` (a zsh qualifier,
# an extglob) and a `**` where bash has no globstar (3.2), the word cannot be
# read. A pattern naming a guarded spelling with no match is refused too: the
# command may run from another directory (a `cd`), and nothing here shows where.
_PROTECTED_GLOB_MAXIMUM_PATTERNS=64
# shellcheck disable=SC2329 # called by is_protected, itself invoked by name
protected_glob() {
  local pattern content alternative match expanded open=$'\001' close=$'\002'
  local -a pending patterns
  PROTECTED_HIT="$1"
  case "$1" in *'('* | *')'*) return 0 ;; esac
  pending=("$1")
  patterns=()
  while [ "${#pending[@]}" -gt 0 ]; do
    pattern=${pending[${#pending[@]} - 1]}
    unset "pending[$((${#pending[@]} - 1))]"
    if [[ "$pattern" =~ ^(.*)\{([^{}]*)\}(.*)$ ]]; then
      content=${BASH_REMATCH[2]}
      case "$content" in
        *,*)
          while :; do
            alternative=${content%%,*}
            pending[${#pending[@]}]="${BASH_REMATCH[1]}$alternative${BASH_REMATCH[3]}"
            [ "$alternative" != "$content" ] || break
            content=${content#*,}
          done
          ;;
        *..*) pending[${#pending[@]}]="${BASH_REMATCH[1]}*${BASH_REMATCH[3]}" ;;
        *) pending[${#pending[@]}]="${BASH_REMATCH[1]}$open$content$close${BASH_REMATCH[3]}" ;;
      esac
      [ $((${#pending[@]} + ${#patterns[@]})) -le "$_PROTECTED_GLOB_MAXIMUM_PATTERNS" ] || return 0
    else
      pattern=${pattern//$open/\{}
      patterns[${#patterns[@]}]=${pattern//$close/\}}
    fi
  done
  # Each match prints as `1<path>`, each pattern with no match as `0<pattern>`.
  expanded=$(
    cd -- "$cwd" 2>/dev/null || exit 1
    shopt -s dotglob nullglob
    shopt -u globskipdots 2>/dev/null
    set +f
    IFS=''
    for pattern in "${patterns[@]}"; do
      # The pattern's leading `(`: bash 3.2 otherwise reads its `)` as the end
      # of this substitution.
      case "$pattern" in (*'**'*) shopt -s globstar 2>/dev/null || exit 1 ;; esac
      content=''
      # shellcheck disable=SC2086 # pathname expansion of the word on purpose
      for match in $pattern; do
        printf '1%s\n' "$match"
        content=1
      done
      [ -n "$content" ] || printf '0%s\n' "$pattern"
    done
  ) || return 0
  PROTECTED_HIT=''
  gaia_safe_read_lines "$expanded" || return 0
  for match in ${GAIA_SAFE_LINES[@]+"${GAIA_SAFE_LINES[@]}"}; do
    case "$match" in
      0*)
        ! gaia_autonomy_names_guarded_spelling "${match#0}" || {
          PROTECTED_HIT="${match#0}"
          return 0
        }
        ;;
      *) ! is_protected_path "${match#1}" || return 0 ;;
    esac
  done
  return 1
}

# is_protected_path <path>: is_protected for a word read literally. A directory
# counts when a file inside it would, so a protected folder cannot go whole.
is_protected_path() {
  local word="$1" resolved relative
  gaia_autonomy_names_guarded_spelling "$word" || return 1
  [ -n "$main_root" ] || return 0
  resolved=$(physical_path "$word" "$cwd")
  relative=$(autonomy_relative_path "$resolved" "$main_root" "$tree_root" ||
    autonomy_relative_path "$resolved" "$main_root" "$(sibling_tree "$resolved")") || return 1
  protected_globs
  if autonomy_protected_match "$relative" "$PROTECTED_GLOBS" ||
    { [ -d "$resolved" ] && autonomy_protected_match "${relative%/}/x" "$PROTECTED_GLOBS"; }; then
    PROTECTED_HIT="$relative"
    return 0
  fi
  return 1
}

deny_protected() {
  park_question "${PROTECTED_HIT:-this path} governs the harness itself (the protected set in .gaia/autonomy-protected-paths.json), so a change to it needs a human. Do not retry it by another tool, shell shape or path spelling."
}

# A command the Bash arm stopped reading found no protected path, so nothing
# here needs a human: Edit and Write are checked by path alone.
# shellcheck disable=SC2329 # invoked by name through gaia_autonomy_bash_gate
deny_unverified() {
  deny "the gate could not verify this command (it is too complex to check which files it writes), so it is refused. Redo the change with the Edit or Write tool, or with a command that spells its paths out and assigns no variables, then continue."
}

# Seconds since the hook started past which the Bash arm stops its scan and
# denies the call with deny_unverified. The hook's registration in
# .claude/settings.json times it out at 10 s and, with onFailure "block",
# refuses the call with a harness message that says nothing about how to
# recover; stopping well short of that, with headroom for a slow start under
# load, keeps the refusal the gate's own actionable one.
AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=6

# bash_gate_within_deadline: run the clearance, then the Bash arm's scan on a
# command it does not clear, in a child and relay its deny, or allow when it
# prints none. A child still running at the deadline is
# killed and the call denied; so is a child that
# fails, since an unfinished scan has verified nothing. The child writes to a
# file rather than to this hook's stdout, so a grandchild it leaves running
# cannot hold the hook's output open past the kill.
bash_gate_within_deadline() {
  local scan_output scan_process watchdog_process remaining_seconds scan_status=0
  scan_output=$(mktemp) || deny_unverified
  (gaia_autonomy_cleared "$GAIA_HOOK_COMMAND" ||
    gaia_autonomy_bash_gate "$GAIA_HOOK_COMMAND" is_protected deny_protected deny_unverified) >"$scan_output" 2>/dev/null &
  scan_process=$!
  # A watchdog rather than a poll loop: wait returns the moment a faster scan
  # exits. The watchdog's streams go to /dev/null so the sleep it leaves
  # behind when killed cannot hold the hook's output open.
  remaining_seconds=$((AUTONOMY_GATE_SCAN_DEADLINE_SECONDS - SECONDS))
  [ "$remaining_seconds" -ge 0 ] || remaining_seconds=0
  (sleep "$remaining_seconds"; kill "$scan_process" 2>/dev/null) >/dev/null 2>&1 </dev/null &
  watchdog_process=$!
  wait "$scan_process" || scan_status=$?
  kill "$watchdog_process" 2>/dev/null || true
  if [ "$scan_status" -ne 0 ]; then
    rm -f "$scan_output"
    deny_unverified
  fi
  cat "$scan_output"
  rm -f "$scan_output"
}

PROTECTED_HIT=''
case "$GAIA_HOOK_TOOL_NAME" in
  AskUserQuestion)
    ask_gate
    ;;
  Edit | Write | MultiEdit | NotebookEdit | Bash | Monitor)
    load "$_gate_directory/lib/audit-loop-write-scan.sh" physical_path
    load "$_gate_directory/lib/bash-write-target.sh" gaia_bash_command_writes_target
    load "$_gate_directory/lib/autonomy-statements.sh" gaia_autonomy_bash_gate
    load "$_gate_directory/lib/autonomy-assignments.sh" _gaia_autonomy_bind
    load "$_gate_directory/lib/autonomy-clearance.sh" gaia_autonomy_cleared
    case "$GAIA_HOOK_TOOL_NAME" in
      NotebookEdit)
        target=$(printf '%s' "$payload" | jq -r '.tool_input["notebook_path"] // "" | strings' 2>/dev/null) ||
          deny "the gate could not read this NotebookEdit call's notebook_path, so it is refused. Retry the call; if it is refused again, stop and report it."
        [ -z "$target" ] || ! is_protected_path "$target" || deny_protected
        ;;
      *)
        if gaia_hook_is_command_tool "$GAIA_HOOK_TOOL_NAME"; then
          [ -z "$GAIA_HOOK_COMMAND" ] || bash_gate_within_deadline
        else
          [ -z "$GAIA_HOOK_FILE_PATH" ] || ! is_protected_path "$GAIA_HOOK_FILE_PATH" || deny_protected
        fi
        ;;
    esac
    ;;
esac
exit 0
