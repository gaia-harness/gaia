#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck disable=SC2034 # the sets are read by the sourcing detectors
#
# The programs a write detector arms through a word that follows the program's
# name, never through the name alone: has_write_verb (audit-loop-write-scan.sh)
# and gaia_bash_command_writes_target (bash-write-target.sh) build their
# patterns from these, and the autonomy gate's clearance (autonomy-clearance.sh)
# refuses an assigned value naming any of them. Each is an extended-regex
# alternation, matched as a whole word.
#
#   GAIA_WRITE_IN_PLACE_PROGRAMS     write the file operands when given -i or
#                                    --in-place
#   GAIA_WRITE_INTERPRETER_PROGRAMS  run code given inline with -c or -e
#   GAIA_WRITE_OPERAND_PROGRAMS      write every operand that follows them
#
# A detector that finds a set empty (this file did not load) reports a write.
# Sourced; defines variables only. Bash 3.2 compatible.

GAIA_WRITE_IN_PLACE_PROGRAMS='sed|perl'
GAIA_WRITE_INTERPRETER_PROGRAMS='python[0-9.]*|node|perl|ruby'
GAIA_WRITE_OPERAND_PROGRAMS='tee|sponge'
