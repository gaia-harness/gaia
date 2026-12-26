#!/usr/bin/env bash
# The owner-read globs of the path classifier. Sourced by audit-scope.sh from
# its own directory, never on its own; does no work at source time. A copy of
# audit-scope.sh without this sibling refuses to init: the globs it reads are
# audited, so classifying without them would under-review.
#
# Bash 3.2 compatible (macOS default). Never `cd`.

# _audit_scope_owner_records <protected-file> <enforcement-file>
#
# Prints an `audited` and a `skip` record for each protected `root` and
# `maintainerRoot` glob and each ENFORCEMENT_PATHS entry. An absent file adds
# nothing. Returns 1 when a present file does not parse: a protected set whose
# `root`, or `maintainerRoot` when present, is not an array of non-empty
# strings, or an ENFORCEMENT_PATHS array that is missing, unclosed, empty, or
# holds a line that is not blank, not a comment and does not start with a
# non-empty single-quoted path. Text after that path is ignored.
# shellcheck disable=SC2016 # jq variables, not shell expansions
_audit_scope_owner_records() {
  if [ -f "$1" ]; then
    jq -r 'def globs: type == "array" and all(.[]; type == "string" and length > 0);
      if (.root | globs) and ((.maintainerRoot // []) | globs) then . else error("root") end
      | .root[], (.maintainerRoot // [])[] | (["audited", .], ["skip", .]) | @tsv' "$1" 2>/dev/null || return 1
  fi
  if [ -f "$2" ]; then
    awk '
      BEGIN { quote = sprintf("%c", 39) }
      /^ENFORCEMENT_PATHS=\(/ { inside = 1; next }
      inside && /^\)/ { closed = 1; exit }
      inside {
        line = $0
        sub(/^[ \t]+/, "", line)
        if (line == "" || substr(line, 1, 1) == "#") next
        rest = substr(line, 2)
        end = index(rest, quote)
        if (substr(line, 1, 1) != quote || end < 2) { bad = 1; exit }
        print "audited\t" substr(rest, 1, end - 1)
        print "skip\t" substr(rest, 1, end - 1)
        count++
      }
      END { if (bad || !closed || count == 0) exit 1 }
    ' "$2" || return 1
  fi
}
