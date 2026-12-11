#!/usr/bin/env bash
# shellcheck shell=bash
#
# The path spellings the autonomy gate arms on: a call or a word that names
# none of them is never resolved against the protected set. autonomy-gate.sh
# reads them in its raw pre-filter, before any fork, so this file stays pure
# bash: an array and a substring match, no subprocess. Matching a spelling is
# not membership in the protected set (.gaia/autonomy-protected-paths.json): a
# spelling added here widens what the gate reads, and, when jq is absent or no
# main checkout resolves, what it refuses on the spelling alone.
#
# Sourced only; does no work at source time. Bash 3.2 compatible.

GAIA_AUTONOMY_GUARDED_SPELLINGS=('.claude/' 'CLAUDE.md' 'CLAUDE.local.md' 'local/protected' 'autonomy-' '.gaia/scripts/' '.gaia/audit/prompts/')

# gaia_autonomy_may_assemble_guarded_spelling <text>: rc 0 when the text holds a
# `NAME=` or `NAME+=` assignment and a `$NAME` or `${` expansion, so a command
# can join fragments into a guarded spelling it never writes in one piece
# (`D=.claude; rm $D/hooks/h.sh`). The raw pre-filter then hands it to the Bash
# arm, which expands plain assignments before it checks a word. Any fragment
# can complete a spelling, so the value is not inspected; the cost of reading
# such a command when it writes nothing protected is the safe side. A path
# built by substitution or a variable set any other way still passes, as the
# gate's header says. Defined above gaia_autonomy_names_guarded_spelling so a
# library that half-loads (a parse error below) never defines that one, whose
# absence skips the pre-filter, without this one.
gaia_autonomy_may_assemble_guarded_spelling() {
  local assignment='(^|[^A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_]*\+?=' expansion='\$[{A-Za-z_]'
  [[ "${1-}" =~ $assignment ]] && [[ "${1-}" =~ $expansion ]]
}

# gaia_autonomy_may_glob <tool_input region>: rc 0 when the region, past the
# brace that opens tool_input, holds `*`, `?`, `[` or `{`, or a `(` joined to
# the character before it (a zsh glob group, an extglob: `CLAUDE.(md|x)`), so a
# command may expand a word to a guarded spelling it never writes
# (`rm CLAUDE.m?`). The raw pre-filter then hands it to the Bash arm, whose
# predicate expands such a word from the session's working directory, a
# joined `(` beside a write widened to the pattern it can match.
gaia_autonomy_may_glob() {
  local joined_paren='[^[:space:];&|()<>$=`]\('
  case "${1#*\{}" in
    *[\*\?\[\{]*) return 0 ;;
  esac
  [[ "${1#*\{}" =~ $joined_paren ]]
}

# gaia_autonomy_names_guarded_spelling <text>: rc 0 when the text contains any
# guarded spelling, or when the list has no members (fail closed: the gate then
# reads the call rather than allowing it).
gaia_autonomy_names_guarded_spelling() {
  local spelling
  [ -n "${GAIA_AUTONOMY_GUARDED_SPELLINGS[*]+set}" ] || return 0
  for spelling in ${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]+"${GAIA_AUTONOMY_GUARDED_SPELLINGS[@]}"}; do
    [[ "${1-}" == *"$spelling"* ]] && return 0
  done
  return 1
}
