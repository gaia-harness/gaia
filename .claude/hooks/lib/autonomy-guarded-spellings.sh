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
