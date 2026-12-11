#!/usr/bin/env bash
# PreToolUse Bash + Monitor hook: ask before a command writes .claude/settings.json.
#
# .claude/settings.json registers every GAIA hook and permission rule, so
# whoever edits it decides which guards run. Under bypassPermissions Claude
# Code's own protected-path check does not fire, and a session can rewrite the
# file with no prompt at all. The Edit, Write and MultiEdit tools are covered by
# a permissions.ask rule in .claude/settings.json rather than by this hook; this
# hook covers the shell. Honest limit: under bypassPermissions Claude Code does
# not honor a hook's ask on this file, so a shell write still goes through there
# with no prompt.
#
# Why ask rather than deny: the guard matches on the target alone and cannot
# read intent. A legitimate change (registering a new hook) and a guard being
# switched off are the same shape, and the party that holds the separating fact
# is the operator, so the call goes to them. Claude Code answers this ask with
# its own permission wording on this file, so the reason below is not displayed;
# it stays for a platform that shows it.
#
# Path rule: the path equals .claude/settings.json or ends with
# /.claude/settings.json after surrounding quotes and one leading ./ are
# removed. Nested package copies (apps/web/.claude/settings.json), worktree
# copies under .claude/worktrees/<name>/ and ~/.claude/settings.json all ask.
# settings.local.json and any other name do not.
#
# There is no exemption marker: a command carrying GAIA_MANIFEST_WRITE= still
# asks, because that marker is the manifest guard's and means nothing here.
#
# Detection is the shared lib/bash-write-target.sh, which the manifest guard
# also sources: redirects, tee, sponge, sed -i, perl -i and a cp/mv destination.
# It is best-effort: shapes it does not recognise pass, for example an in-place
# flag that does not begin with -i (perl -pi, sed -Ei, sed --in-place),
# python -c writing the file, and git-mediated restores. A command the detector
# cannot read in full counts as a write and asks.
#
# The ask is JSON on stdout with exit 0. A payload the hook cannot read, or a
# library it cannot load, blocks the call with exit 2.
set -euo pipefail

payload=''
IFS= read -r -d '' payload || :
# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. The contract the literals below
# satisfy lives in .claude/hooks/lib/jq-availability.sh.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
set +e
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
set -e
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-settings-write.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the settings write guard' "$payload" tool_input 'settings.json'

set +e
# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
set -e
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-settings-write.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi

set +e
# shellcheck source=lib/bash-write-target.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/bash-write-target.sh" ] && . "$_jq_library_directory/bash-write-target.sh" 2>/dev/null
set -e
if ! type gaia_bash_command_writes_target >/dev/null 2>&1; then
  printf 'BLOCKED: block-settings-write.sh cannot load lib/bash-write-target.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
# The detector reports a write when one of its own libraries did not load, which
# would ask with the wrong reason. Each test names what that file defines last.
unloaded_library=''
type gaia_safe_read_pipe >/dev/null 2>&1 || unloaded_library=safe-read.sh
[ -n "${GAIA_WRITE_OPERAND_PROGRAMS:-}" ] || unloaded_library=write-programs.sh
if [ -n "$unloaded_library" ]; then
  printf 'BLOCKED: block-settings-write.sh cannot load lib/%s, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' "$unloaded_library" >&2
  exit 2
fi

# An empty payload names nothing to guard; one the reader cannot read is
# refused, since it may name a protected write.
gaia_hook_payload_read_or_refuse "$payload" block-settings-write.sh

ASK_REASON='CONFIRM: this command writes .claude/settings.json, the file that registers every GAIA hook and permission rule. This guard asks on the target alone, whatever the change does, because no automatic test tells an intended settings change apart from a guard being switched off. Approve only a change you meant; otherwise deny it. Claude: do not retry this write by another route (another tool, shell shape or path spelling) to get past this prompt.'

ask() {
  jq -n --arg reason "$ASK_REASON" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: $reason
    }
  }' || {
    # A jq that cannot print leaves no decision, and any exit other than 2 lets
    # the write through unprompted.
    printf 'BLOCKED: block-settings-write.sh could not print its confirmation for this settings.json write. Retry the call; if it is refused again, stop and report it.\n' >&2
    exit 2
  }
  exit 0
}

# Called by name from gaia_bash_command_writes_target.
# shellcheck disable=SC2329
is_settings_path() {
  local candidate_path
  candidate_path=$(gaia_write_target_strip_quotes "$1")
  candidate_path=${candidate_path#./}
  [[ "$candidate_path" == ".claude/settings.json" || "$candidate_path" == */.claude/settings.json ]]
}

gaia_hook_is_command_tool "$GAIA_HOOK_TOOL_NAME" || exit 0
command_line="$GAIA_HOOK_COMMAND"
[[ -n "$command_line" ]] || exit 0
gaia_bash_command_writes_target "$command_line" is_settings_path && ask
exit 0
