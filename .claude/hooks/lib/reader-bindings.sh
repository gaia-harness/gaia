#!/usr/bin/env bash
# Shell-variable bindings for the read-side secret guard. Sourced by
# .claude/hooks/block-sensitive-read.sh beside lib/reader-operands.sh, whose
# _gaia_ro_emit calls _gaia_ro_emit_bound here. Does no work at source time.
#
# A read through a variable the same command binds, by a `for NAME in` word
# list or a `NAME=value` assignment, is not judged word by word: it fails
# closed. Judging each bound word would cost a scan that grows with the
# command, and a PreToolUse hook that runs past its timeout does not block.
# Only a bare `$NAME` or `${NAME}` reference counts, anywhere in an operand
# (`config/$f`, a sed script); any other reference form, or a variable set any
# other way, is judged on its text alone. lib/reader-operands.sh keeps write
# redirect targets and here-strings out of this check.

_gaia_ro_command_text=''
GAIA_READER_BOUND_READ='<a read through a variable this command binds>'

# gaia_reader_bind_variables <command-text>: keep the whole command, because a
# loop's word list and the body that reads its variable land in different
# segments.
gaia_reader_bind_variables() {
  _gaia_ro_command_text=$1
}

# Print GAIA_READER_BOUND_READ, which the hook denies, when the operand holds a
# bare reference to a name the command binds. One regex test against the
# command per reference, so the cost grows with the operand's references, not
# with how many words a binding holds.
_gaia_ro_emit_bound() {
  local rest="$1" name
  local separator='(^|[[:space:];&|(])'
  # shellcheck disable=SC2016 # a literal dollar sign in a regex, never expanded
  local reference_pattern='\$(\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))'

  while [[ "$rest" =~ $reference_pattern ]]; do
    name=${BASH_REMATCH[2]}${BASH_REMATCH[3]}
    rest=${rest#*"${BASH_REMATCH[0]}"}
    if [[ "$_gaia_ro_command_text" =~ ${separator}(for[[:space:]]+${name}[[:space:]]+in([[:space:]]|$)|${name}=) ]]; then
      printf '%s\n' "$GAIA_READER_BOUND_READ"
      return 0
    fi
  done
}
