#!/usr/bin/env bash
# verify-audit-roster-registration.sh: the unowned, light-review and
# release-skip reads the later siblings share.
#
# verify-audit-roster.sh sources it from its own directory before the other
# siblings, so it runs over the same globals; it is never run on its own. Its
# last line tells the parent it was read to the end.
#
# Bash 3.2 compatible (macOS-default bash).

# shellcheck disable=SC2034,SC2154  # the roster globals cross files: the parent and the other siblings set and read them

# The `unowned:` list, read ONCE for the two readers that need it: the dialect
# gate and the coverage invariant. Not an optimization -- both must see the
# same entries, and a second call is a second chance for the two to disagree
# about which lines the block holds.
unowned_records="$(_audit_scope_parse_unowned < "$config")"

# The light-review keys, read once for the dialect-and-coverage pass and the
# scalar checks after it.
light_records="$(_audit_scope_parse_light < "$config")"

# The classifier's reading of the release-skip key, as SKIPCLASS records for the
# drift comparison. Absent from a library copy that predates the key, in which
# case there is no second reader to compare against: the SKIPREADER record is
# what arms the comparison, since an empty SKIPCLASS set alone cannot tell "the
# classifier keys no member" from "there is no classifier reading".
skip_class_records=""
if command -v audit_roster_release_skip_members >/dev/null 2>&1; then
  skip_class_records="$(printf 'SKIPREADER\n'; audit_roster_release_skip_members "$config" | awk 'NF { printf "SKIPCLASS\t%s\n", $1 }')"
fi

_verify_roster_sibling_loaded=registration
