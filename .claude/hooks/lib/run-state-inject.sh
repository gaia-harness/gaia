# shellcheck shell=bash
# run-state-inject.sh: the run STATE.md block workflow-doctrine-inject.sh adds
# after a compaction. Sourced by that hook on SessionStart source `compact`
# only; does no work at source time.
#
# A session waiting on a long run (`gaia audit run`, the branch verify) can be
# compacted mid-wait, and the summary can drop the head sha, the rulings and
# the outcome plan. The pre-wait checkpoint (wiki/concepts/PR Merge
# Workflow.md, `#### Run it`) writes them to the run's STATE.md; this block
# puts that file back in context.
#
# Which file: `<main root>/.gaia/local/runs/<folder>/STATE.md`, where <folder>
# is the branch key with `branch:` dropped (.claude/doctrine/execution.md,
# `## Run folder`), or `session-<session id>` for a session key, a hashed
# off-grammar branch, or a session on the default branch in the main checkout.
# A branch whose own folder has no STATE.md falls back to the session folder,
# where .claude/doctrine/context-checkpoint.md saves a checkpoint taken with
# no run folder.
#
# Bound: the caller passes the bytes left under Claude Code's 10,000-character
# additionalContext cap. A file that does not fit is cut, and the cut ends with
# a line naming the full file's path. Bytes are counted (LC_ALL=C), never
# fewer than characters, so the cap holds for any text.

# run_state_block <main root> <branch folder or empty> <session id> <budget bytes>
# Prints the block, or nothing when no STATE.md exists or the budget cannot
# hold the header and the truncation line. Always returns 0.
run_state_block() {
  # Bash 3.2's `read -n` counts bytes while `${#body}` counts characters in a
  # UTF-8 locale, so a cut multibyte file would read as whole.
  local LC_ALL=C
  local main_root="$1" branch_folder="$2" session_id="$3" budget="$4"
  local runs="$main_root/.gaia/local/runs" state_file="" header cut_line body
  if [ -n "$branch_folder" ] && [ -f "$runs/$branch_folder/STATE.md" ]; then
    state_file="$runs/$branch_folder/STATE.md"
  elif [ -n "$session_id" ] && [ -f "$runs/session-$session_id/STATE.md" ]; then
    state_file="$runs/session-$session_id/STATE.md"
  fi
  [ -n "$state_file" ] && [ -r "$state_file" ] || return 0
  header="Run state re-injected after compaction, from $state_file:"
  cut_line="[truncated: read the full file at $state_file]"
  [ "$budget" -gt $((${#header} + ${#cut_line} + 2)) ] || return 0
  body=""
  # Read only what could fit, so an oversize file costs no more than a full one.
  IFS= read -r -d '' -n $((budget - ${#header})) body <"$state_file" || true
  if [ $((${#header} + 1 + ${#body})) -gt "$budget" ]; then
    body="${body:0:$((budget - ${#header} - ${#cut_line} - 2))}"$'\n'"$cut_line"
  fi
  printf '%s\n%s' "$header" "$body"
}
