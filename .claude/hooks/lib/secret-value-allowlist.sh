#!/usr/bin/env bash
# Value judgement for the dotenv-style assignment rule of block-secrets-write.sh.
#
# Sourced by that hook; defines functions and patterns, building one pattern
# string at source time and leaving no loop variable behind. Bash 3.2
# compatible. Everything here matches in bash, and after_equals and trim_value
# return through a variable: a command substitution, grep or sed per line adds
# processes, and a hook that outruns its timeout does not block.

[ -n "${GAIA_SECRET_VALUE_ALLOWLIST_SH:-}" ] && return 0
GAIA_SECRET_VALUE_ALLOWLIST_SH=1

# after_equals <text>: after_equals_value is what follows the first `=`. A regex,
# not `${text#*=}`: bash 3.2's shortest-prefix strip grows with the square of the
# text when the `=` is late, and a hook past its timeout does not block.
after_equals() {
  # shellcheck disable=SC2034 # read by the sourcing hook
  if [[ "$1" =~ ^[^=]*=(.*)$ ]]; then
    after_equals_value=${BASH_REMATCH[1]}
  else
    after_equals_value=$1
  fi
}

surrounding_space_pattern='^[[:space:]]*(.*[^[:space:]])?[[:space:]]*$'
double_quoted_pattern='^"(.*)"$'
single_quoted_pattern="^'(.*)'\$"

# Strip surrounding whitespace, then one matched pair of surrounding quotes,
# into trimmed_value. A pattern that cannot match leaves the text as it was,
# never empty, since an empty value is allowed. Each regex runs only when its
# glob says the regex could change the value: bash compiles a regex on every
# `=~`, so on Linux each one costs several times a glob test.
trim_value() {
  trimmed_value=$1
  if [[ "$trimmed_value" == [[:space:]]* || "$trimmed_value" == *[[:space:]] ]] && [[ "$trimmed_value" =~ $surrounding_space_pattern ]]; then trimmed_value=${BASH_REMATCH[1]}; fi
  if [[ "$trimmed_value" == \"*\" ]] && [[ "$trimmed_value" =~ $double_quoted_pattern ]]; then trimmed_value=${BASH_REMATCH[1]}; fi
  if [[ "$trimmed_value" == \'*\' ]] && [[ "$trimmed_value" =~ $single_quoted_pattern ]]; then trimmed_value=${BASH_REMATCH[1]}; fi
}

# secret_shaped <text>: 0 when the text carries a run of 13+ alphanumerics
# mixing letters and digits. Prose does not take that shape. Its honest limit:
# an all-letter secret clears it, and so does anything under 13 characters.
# A run of 13+ mixing both classes is exactly a 13-character window holding a
# letter next to a digit, so one pattern covers it: one branch per position of
# that pair. No loop over the text, since a loop that re-copies it each pass
# runs past the hook timeout, and a hook past its timeout does not block.
secret_shaped_pattern=''
for pair_offset in 0 1 2 3 4 5 6 7 8 9 10 11; do
  secret_shaped_pattern+="${secret_shaped_pattern:+|}[A-Za-z0-9]{$pair_offset}([0-9][A-Za-z]|[A-Za-z][0-9])[A-Za-z0-9]{$((11 - pair_offset))}"
done
unset pair_offset
# The bare pair first: that small pattern compiles in a fraction of the time
# the full one does, and most text holds no letter next to a digit.
letter_digit_pair_pattern='[0-9][A-Za-z]|[A-Za-z][0-9]'
secret_shaped() {
  [[ "$1" =~ $letter_digit_pair_pattern ]] && [[ "$1" =~ $secret_shaped_pattern ]]
}

# The placeholder shapes match case-insensitively, by nocasematch switched on
# for that one match only, so value_allowed's literal list stays case-sensitive.
placeholder_pattern='^\$\{[A-Za-z_][A-Za-z0-9_]*\}$|^\$[A-Za-z_][A-Za-z0-9_]*$|^\$\([^)]+\)$|^<.+>$|^(your|fake|dummy)[-_]|^example'
reference_pattern='^\$[0-9]$|^\$\{[0-9]+\}$|^\$\{[A-Za-z_][A-Za-z0-9_]*:?[-+?=]\}$|^(\$\{[A-Za-z_][A-Za-z0-9_]*\})+$|^\$\{[A-Za-z_][A-Za-z0-9_]*\}([/.][A-Za-z0-9_-]{1,12})+$'

# value_allowed <value>: 0 when the value carries no literal secret. Every arm
# is a shape heuristic, not a proof. The your-/fake-/dummy-/example prefix
# arms match the start of the value and admit any tail; the other arms match
# the whole value.
#
# `$(mint_key)` and `$(echo <a-literal-secret>)` are the same shape, so the
# substitution arm admits both; separating them needs reading the command, and
# this allowlist does not claim to.
value_allowed() {
  local candidate_value="$1" is_placeholder=0 restore_case='-u'
  if [ -z "$candidate_value" ]; then
    return 0
  fi
  case "$candidate_value" in
    x|xx|xxx|xxxx|changeme|CHANGEME|REPLACE_ME|TODO|PLACEHOLDER|placeholder)
      return 0 ;;
  esac
  if shopt -q nocasematch; then restore_case='-s'; fi
  shopt -s nocasematch
  if [[ "$candidate_value" =~ $placeholder_pattern ]]; then is_placeholder=1; fi
  shopt "$restore_case" nocasematch
  if [ "$is_placeholder" -eq 1 ]; then
    return 0
  fi
  # A shell declaration (`export FOO_KEY=…`) reaches this rule too, and those
  # values are variable references far more often than dotenv literals are.
  # The bare-identifier arm above admits none of the ordinary expansion forms,
  # so these whole-value shapes are allowed alongside it: a positional in
  # either spelling (`$1`, `${1}`), an expansion whose operand is EMPTY
  # (`${VAR:-}`, `${VAR:?}`), a value that is nothing but braced references
  # (`${A}${B}`), and an expansion followed by a path (`${ROOT}/dev.pem`).
  #
  # Each is anchored end to end, and the operand arm requires the operand to be
  # empty rather than merely short: a default value is exactly where a real
  # secret lands, and no shape test tells `${K:-550e8400-e29b-41d4-a716-…}`
  # from a legitimate one, because a segmented secret has the same structure a
  # placeholder does. The all-references arm needs no bound at all, since a
  # value made only of references contains no literal to hide one in.
  #
  # The path arm bounds each segment. Requiring the literal to open with `/` or
  # `.` bounds only where the tail starts, not how long it runs, so on its own
  # the separator would unlock the whole character set a secret is written in:
  # `${X}/sk-live-…` is one segment, not a path. Bounding each segment keeps
  # `${ROOT}/dev.pem` and drops the secret.
  #
  # These deliberately do NOT match a value containing `$(…)`. A reference
  # inside a substitution body would otherwise re-open the splice bypass the
  # `$(…)` arm above exists to close, since `$(echo ${X})<secret>` contains a
  # reference like any other.
  if [[ "$candidate_value" =~ $reference_pattern ]]; then
    return 0
  fi
  return 1
}
