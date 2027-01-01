#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck disable=SC2034 # the deny reasons are read by the sourcing guard
#
# The gate-input path classes of block-audit-loop-write.sh: the protected
# folder (the audit-loop directory, the checkpoint override and every other
# occupant) and the per-session context and effort readings. Holds their deny
# reasons and their path predicates. One library holds these classes because
# guarded_class reads every spelling in one pass. Sourced by that guard; it is not a hook and
# carries no registration.
#
# Bash 3.2 compatible.

DENY_STATE_MESSAGE="BLOCKED: block-audit-loop-write.sh: <main>/.gaia/local/protected/audit-loop/ sits in the protected folder, which only GAIA's own hooks, scripts and audit driver or a human write, the human by hand from a terminal outside Claude Code. Claude never writes, edits, moves or deletes it."
DENY_CONTEXT_MESSAGE="BLOCKED: block-audit-loop-write.sh: the context readings (<main>/.gaia/local/cache/shared/context/) are written by the statusline on each render, and the context checkpoint trusts them. Claude never writes, edits, moves or deletes them."
DENY_EFFORT_MESSAGE="BLOCKED: block-audit-loop-write.sh: the effort readings (<main>/.gaia/local/cache/shared/effort/) are written by the end-of-turn hook, and the usage records trust them. Claude never writes, edits, moves or deletes them."
DENY_OVERRIDE_MESSAGE="BLOCKED: block-audit-loop-write.sh: <main>/.gaia/local/protected/checkpoint-override.json is the per-machine context checkpoint override, and only a human edits the override, by hand from outside Claude Code. Claude never creates, writes, edits, moves or deletes it. GAIA's writable per-machine opt-ins live in <main>/.gaia/local/settings.json, which this guard does not cover."
DENY_FOLDER_MESSAGE="BLOCKED: block-audit-loop-write.sh: <main>/.gaia/local/protected/ holds state GAIA's gates trust, and only GAIA's own hooks, scripts and audit driver or a human write <main>/.gaia/local/protected/, the human by hand from a terminal outside Claude Code. Claude never creates, writes, edits, moves or deletes anything in it."

# protected_class <path> <folder>: print the class a path inside, or equal to,
# the protected folder names. The audit-loop directory and the exact
# override file name get their own message; every other occupant, a sibling
# such as `protected/checkpoint-override.json.bak` included, is the folder.
protected_class() {
  case "$1" in
    "$2/audit-loop" | "$2/audit-loop"/*) printf state ;;
    "$2/checkpoint-override.json") printf override ;;
    *) printf folder ;;
  esac
}

# guarded_class <path>: print the guarded class a path spelling names, or
# nothing. The protected arm pairs the folder itself with its children, so a
# sibling beside it such as `.gaia/local/protected-notes.md` and the writable
# opt-ins file `.gaia/local/settings.json` do not match.
guarded_class() {
  case "$1" in
    */.gaia/local/protected/* | */.gaia/local/protected) protected_class "$1" "${1%%/.gaia/local/protected*}/.gaia/local/protected" ;;
    */.gaia/local/cache/shared/context/* | */.gaia/local/cache/shared/context) printf context ;;
    */.gaia/local/cache/shared/effort/* | */.gaia/local/cache/shared/effort) printf effort ;;
  esac
}
