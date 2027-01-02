#!/usr/bin/env bash
# shellcheck shell=bash
#
# The per-session rate-limit reading arm of block-audit-loop-write.sh. Sourced
# by that guard after audit-loop-write-scan.sh, which defines the shell_scan,
# writes_named and runs_guarded_script this arm calls; it is not a hook and
# carries no registration.
#
# WHY. The /gaia-next usage pause and the check before an audit trust each
# session's own rate-limit reading (one file per session under the readings
# folder) and the percentages a person set. A session that could write either
# through its own tools could silence or forge them. GAIA's mod
# (.claude/skills/gaia-mod) writes both by running rate-limits.sh itself, not
# through a tool call: the percentages only when the person typed /gaia-limits.
# The guard refuses the natural spellings only; its header names the spellings
# it does not read.
#
# The readings folder (the folder itself and anything in it) and the legacy
# shared file are guarded as paths, read the way the guard reads every other
# guarded path. `rate-limits.sh` run with a write verb is refused. Reading stays
# allowed.
#
# The root comes from the caller, so this file holds no bare local-state path.
#
# Bash 3.2 compatible.

# The path fragment below the main checkout's local state. Slashless, so it also
# names the folder spelled with no trailing slash and the legacy shared file
# `rate-limits.json`.
GAIA_RATE_LIMITS_GUARD_READINGS_SUFFIX='cache/shared/rate-limits'

# shellcheck disable=SC2034 # read by the sourcing guard's deny
DENY_RATE_LIMITS_MESSAGE="BLOCKED: block-audit-loop-write.sh: a session's usage reading (<main>/.gaia/local/cache/shared/rate-limits/<session>.json) and the usage percentages are written by GAIA's mod (.claude/skills/gaia-mod) alone, and GAIA's usage pauses trust them. Claude never writes, edits, moves or deletes a reading or the folder holding it, and never runs rate-limits.sh with a write verb or calls gaia_rate_limits_write. To change the percentages, the person types /gaia-limits. A person clears a wrong reading by deleting the file in their own shell outside Claude Code. Reading it (rate-limits.sh read, cat, jq) is allowed."

# gaia_rate_limits_guard_path <literal-path> <resolved-path>
# rc 0 when the path names a reading, the folder or the legacy file: by its
# literal spelling (survives a symlink that cannot be resolved) or by its
# physical resolution (a linked worktree's symlink resolves to the main
# checkout's folder).
gaia_rate_limits_guard_path() {
  [[ $1 == *"$GAIA_RATE_LIMITS_GUARD_READINGS_SUFFIX"* || $2 == *"$GAIA_RATE_LIMITS_GUARD_READINGS_SUFFIX"* ]]
}

# gaia_rate_limits_guard_writes_file <command>
# rc 0 when the command writes, moves or deletes a reading, the folder or the
# legacy file, read the way the guard reads every other guarded
# path (redirect target, or a write verb outside quotes, with the unsound-reading
# fallback). Naming one to read it (cat, jq) is allowed.
gaia_rate_limits_guard_writes_file() {
  local delimiters='[[:space:]"'\'';|&)<>]'
  local names_re="$GAIA_RATE_LIMITS_GUARD_READINGS_SUFFIX(\\.json)?(/|$delimiters|\$)"
  [[ "$1" =~ $names_re ]] || return 1
  # Rescanned: runs_guarded_script, called before this, overwrites the scan.
  shell_scan "$1"
  writes_named "$1" "$names_re"
}

# names_rate_limits_write <script-word> <next-word>: the words_run_guarded_script
# matcher for rate-limits.sh run with a write verb as its first argument (a lone
# `-n` syntax check is excepted by the walker). Any other verb, `read` included, is allowed.
# invoked through runs_guarded_script's matcher name
# shellcheck disable=SC2329
names_rate_limits_write() {
  case "$1" in
    rate-limits.sh | */rate-limits.sh) [ "${2-}" = write ] || [ "${2-}" = write-levels ] ;;
    *) return 1 ;;
  esac
}

# gaia_rate_limits_guard_runs_write <command>: rc 0 when a simple command in
# the line executes rate-limits.sh with a write verb.
gaia_rate_limits_guard_runs_write() {
  case "$1" in
    *rate-limits.sh*) ;;
    *) return 1 ;;
  esac
  runs_guarded_script "$1" names_rate_limits_write
}
