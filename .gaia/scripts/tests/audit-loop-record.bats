#!/usr/bin/env bats
# Guards .gaia/scripts/audit-loop-record.sh, the one writer of the PR body's
# `## Audit rounds` section.
#
# A refusal must be reachable: each malformed-marker body below is driven to
# exit 1 with no output file created.
#
# `gh` is a stub on PATH serving fixture JSON and logging its argv, so the
# "body never on a command line" claim runs against the real script. Assertion
# style follows .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/audit-loop-record.sh"
  START='<!-- gaia:audit-rounds:start -->'
  END='<!-- gaia:audit-rounds:end -->'
  TEMPORARY_DIRECTORY="$BATS_TEST_TMPDIR"
  command -v jq >/dev/null 2>&1 || skip "jq missing"
}

# values <total> <members-json> <grants>: write $TEMPORARY_DIRECTORY/values.json.
values() {
  printf '{"total":%s,"members":%s,"grants":%s}\n' "$1" "$2" "$3" > "$TEMPORARY_DIRECTORY/values.json"
}

# section_for <body-file>: the lines from the start marker through the end
# marker, for the strict parser.
section_lines() {
  awk -v start_marker="$START" -v end_marker="$END" '
    $0 == start_marker { on = 1 }
    on { print }
    $0 == end_marker { exit }
  ' "$1"
}

# parse_section <body-file>: strict parse of the section. Prints
# `<total> <grants> <member>=<n>...`; returns 1 on any deviation from the shape.
parse_section() {
  local section count line total grants members names sorted
  section="$(section_lines "$1")"
  count="$(printf '%s\n' "$section" | wc -l | tr -d ' ')"
  [ "$count" -eq 5 ] || return 1
  [ "$(printf '%s\n' "$section" | sed -n 1p)" = "$START" ] || return 1
  [ "$(printf '%s\n' "$section" | sed -n 2p)" = '## Audit rounds' ] || return 1
  [ -z "$(printf '%s\n' "$section" | sed -n 3p)" ] || return 1
  [ "$(printf '%s\n' "$section" | sed -n 5p)" = "$END" ] || return 1
  line="$(printf '%s\n' "$section" | sed -n 4p)"
  printf '%s\n' "$line" | grep -Eq '^Total rounds: [0-9]+; per member: (none|code-audit-[a-z0-9-]+ [0-9]+(, code-audit-[a-z0-9-]+ [0-9]+)*); human grants: [0-9]+; budget grants: [0-9]+; automatic grants: [0-9]+\.$' || return 1
  total="$(printf '%s\n' "$line" | sed -E 's/^Total rounds: ([0-9]+);.*/\1/')"
  grants="$(printf '%s\n' "$line" | sed -E 's/.*human grants: ([0-9]+); budget grants: [0-9]+; automatic grants: [0-9]+\.$/\1/')"
  members="$(printf '%s\n' "$line" | sed -E 's/^.*per member: (.*); human grants: .*$/\1/')"
  if [ "$members" = none ]; then
    printf '%s %s\n' "$total" "$grants"
    return 0
  fi
  names="$(printf '%s\n' "$members" | tr ',' '\n' | sed -E 's/^ *//; s/ [0-9]+$//')"
  sorted="$(printf '%s\n' "$names" | LC_ALL=C sort)"
  [ "$names" = "$sorted" ] || return 1
  printf '%s %s %s\n' "$total" "$grants" "$(printf '%s\n' "$members" | sed -E 's/, /;/g; s/ /=/g')"
}

# byte_offset <file> <literal>: byte offset of the first occurrence.
byte_offset() {
  grep -b -o -F -m1 -- "$2" "$1" | head -n 1 | cut -d: -f1
}

# outside_equal <original> <result>: every byte before the start marker and
# every byte after the end marker's text is identical.
outside_equal() {
  local original_start result_start original_end result_end
  original_start="$(byte_offset "$1" "$START")"
  result_start="$(byte_offset "$2" "$START")"
  [ "$original_start" = "$result_start" ] || return 1
  # BSD head rejects `-c 0`, and both starts are equal here, so a section at
  # byte 0 has no prefix to compare.
  if [ "$original_start" -gt 0 ]; then
    head -c "$original_start" "$1" > "$TEMPORARY_DIRECTORY/o.pre"
    head -c "$result_start" "$2" > "$TEMPORARY_DIRECTORY/r.pre"
    cmp -s "$TEMPORARY_DIRECTORY/o.pre" "$TEMPORARY_DIRECTORY/r.pre" || return 1
  fi
  original_end="$(byte_offset "$1" "$END")"
  result_end="$(byte_offset "$2" "$END")"
  tail -c "+$(( original_end + ${#END} + 1 ))" "$1" > "$TEMPORARY_DIRECTORY/o.post"
  tail -c "+$(( result_end + ${#END} + 1 ))" "$2" > "$TEMPORARY_DIRECTORY/r.post"
  cmp -s "$TEMPORARY_DIRECTORY/o.post" "$TEMPORARY_DIRECTORY/r.post"
}

record_offline() {
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json" --body-in "$1" --body-out "$2"
}

# ---------------------------------------------------------------------------
# Offline splice
# ---------------------------------------------------------------------------

@test "offline: a body with no section or an empty or unterminated body gets the section appended" {
  printf 'case: %s\n' 'a body with no section gets one appended after a blank line' >&2
  values 3 '{"code-audit-frontend":3}' 0
  printf 'Summary line\n\nMore text\n' > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  grep -qxF "$START" "$TEMPORARY_DIRECTORY/out.md"
  head -c "$(wc -c < "$TEMPORARY_DIRECTORY/in.md")" "$TEMPORARY_DIRECTORY/out.md" | cmp -s - "$TEMPORARY_DIRECTORY/in.md"
  [ "$(sed -n 4p "$TEMPORARY_DIRECTORY/out.md")" = "" ]
  [ "$(sed -n 5p "$TEMPORARY_DIRECTORY/out.md")" = "$START" ]
  parse_section "$TEMPORARY_DIRECTORY/out.md" > "$TEMPORARY_DIRECTORY/parsed"
  [ "$(cat "$TEMPORARY_DIRECTORY/parsed")" = "3 0 code-audit-frontend=3" ]
  printf 'case: %s\n' 'an empty body gets the section alone' >&2
  values 1 '{"code-audit-frontend":1}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  [ "$(sed -n 1p "$TEMPORARY_DIRECTORY/out.md")" = "$START" ]
  parse_section "$TEMPORARY_DIRECTORY/out.md" >/dev/null
  printf 'case: %s\n' 'an unterminated last line still gets one blank line before the section' >&2
  values 1 '{"code-audit-frontend":1}' 0
  printf 'no trailing newline' > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  [ "$(sed -n 1p "$TEMPORARY_DIRECTORY/out.md")" = 'no trailing newline' ]
  [ "$(sed -n 2p "$TEMPORARY_DIRECTORY/out.md")" = '' ]
  [ "$(sed -n 3p "$TEMPORARY_DIRECTORY/out.md")" = "$START" ]
}

@test "offline: an existing section is replaced in place, outside bytes identical" {
  printf 'case: %s\n' 'an existing section is replaced in place, outside bytes identical' >&2
  values 4 '{"code-audit-frontend":4,"code-audit-maintainer-shell":2}' 1
  printf 'before line\r\nsecond before\n\n%s\n## Audit rounds\n\nTotal rounds: 9; per member: x; human grants: 9.\n%s\n\nafter line\r\nlast after\n' \
    "$START" "$END" > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  outside_equal "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  parse_section "$TEMPORARY_DIRECTORY/out.md" > "$TEMPORARY_DIRECTORY/parsed"
  [ "$(cat "$TEMPORARY_DIRECTORY/parsed")" = "4 1 code-audit-frontend=4;code-audit-maintainer-shell=2" ]
  [ "$(grep -cF "$START" "$TEMPORARY_DIRECTORY/out.md")" -eq 1 ]
  printf 'case: %s\n' 'a section that was the last line without a newline is replaced' >&2
  values 2 '{"code-audit-frontend":2}' 0
  printf 'text\n%s\nold\n%s' "$START" "$END" > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  [ "$(sed -n 1p "$TEMPORARY_DIRECTORY/out.md")" = text ]
  parse_section "$TEMPORARY_DIRECTORY/out.md" >/dev/null
  printf 'case: %s\n' 'a section starting on line 1 is replaced, the trailing bytes kept' >&2
  values 2 '{"code-audit-frontend":2}' 0
  printf '%s\nold\n%s\n\nafter line\n' "$START" "$END" > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  [ "$(sed -n 1p "$TEMPORARY_DIRECTORY/out.md")" = "$START" ]
  outside_equal "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  parse_section "$TEMPORARY_DIRECTORY/out.md" > "$TEMPORARY_DIRECTORY/parsed"
  [ "$(cat "$TEMPORARY_DIRECTORY/parsed")" = "2 0 code-audit-frontend=2" ]
}

@test "offline: running twice is idempotent" {
  values 3 '{"code-audit-frontend":3}' 0
  printf 'Body\n' > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/once.md"
  [ "$status" -eq 0 ]
  record_offline "$TEMPORARY_DIRECTORY/once.md" "$TEMPORARY_DIRECTORY/twice.md"
  [ "$status" -eq 0 ]
  cmp -s "$TEMPORARY_DIRECTORY/once.md" "$TEMPORARY_DIRECTORY/twice.md"
}

@test "offline: a hand-edited higher count or garbage text is replaced by the computed one" {
  values 2 '{"code-audit-frontend":2}' 0
  printf 'x\n%s\nTotal rounds: 99; per member: code-audit-frontend 99; human grants: 99.\nrubbish <script>\n%s\ny\n' \
    "$START" "$END" > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  parse_section "$TEMPORARY_DIRECTORY/out.md" > "$TEMPORARY_DIRECTORY/parsed"
  [ "$(cat "$TEMPORARY_DIRECTORY/parsed")" = "2 0 code-audit-frontend=2" ]
  grep -q 'rubbish' "$TEMPORARY_DIRECTORY/out.md" && return 1
  grep -q '99' "$TEMPORARY_DIRECTORY/out.md" && return 1
  true
}

@test "offline: another audit section inside the span moves above the start marker instead of being deleted" {
  values 2 '{"code-audit-frontend":2}' 0
  printf 'Summary\n\n%s\n## Waived below triage threshold (not filed)\n\n- a.sh:1 holistic/unclassified: kept reason\n\n## Audit rounds\n\nTotal rounds: 1; per member: code-audit-frontend 1; human grants: 0.\n%s\n' \
    "$START" "$END" > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  parse_section "$TEMPORARY_DIRECTORY/out.md" > "$TEMPORARY_DIRECTORY/parsed"
  [ "$(cat "$TEMPORARY_DIRECTORY/parsed")" = "2 0 code-audit-frontend=2" ]
  waived_line="$(grep -nxF '## Waived below triage threshold (not filed)' "$TEMPORARY_DIRECTORY/out.md" | cut -d: -f1)"
  reason_line="$(grep -nxF -- '- a.sh:1 holistic/unclassified: kept reason' "$TEMPORARY_DIRECTORY/out.md" | cut -d: -f1)"
  start_line="$(grep -nxF "$START" "$TEMPORARY_DIRECTORY/out.md" | cut -d: -f1)"
  [ -n "$waived_line" ]
  [ -n "$reason_line" ]
  [ "$waived_line" -lt "$reason_line" ]
  [ "$reason_line" -lt "$start_line" ]
  [ "$(sed -n 1p "$TEMPORARY_DIRECTORY/out.md")" = Summary ]
  record_offline "$TEMPORARY_DIRECTORY/out.md" "$TEMPORARY_DIRECTORY/twice.md"
  [ "$status" -eq 0 ]
  cmp -s "$TEMPORARY_DIRECTORY/out.md" "$TEMPORARY_DIRECTORY/twice.md"
}

@test "offline: members are written sorted whatever the input order" {
  values 3 '{"code-audit-z":1,"code-audit-a":2,"code-audit-m-n":3}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  parse_section "$TEMPORARY_DIRECTORY/out.md" > "$TEMPORARY_DIRECTORY/parsed"
  [ "$(cat "$TEMPORARY_DIRECTORY/parsed")" = "3 0 code-audit-a=2;code-audit-m-n=3;code-audit-z=1" ]
}

@test "offline: no members prints none and still parses" {
  values 0 '{}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  parse_section "$TEMPORARY_DIRECTORY/out.md" > "$TEMPORARY_DIRECTORY/parsed"
  [ "$(cat "$TEMPORARY_DIRECTORY/parsed")" = "0 0" ]
}

@test "offline: values can be read from stdin" {
  printf 'Body\n' > "$TEMPORARY_DIRECTORY/in.md"
  run bash -c 'printf "{\"total\":1,\"members\":{\"code-audit-frontend\":1},\"grants\":0}" | bash "$0" --pr 12 --values-json - --body-in "$1" --body-out "$2"' \
    "$SCRIPT" "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  parse_section "$TEMPORARY_DIRECTORY/out.md" >/dev/null
}

# ---------------------------------------------------------------------------
# Refusals: exit 1 and the output file is never created
# ---------------------------------------------------------------------------

assert_refused() {
  # $1 body printf format, rest printf args
  local format="$1"
  shift
  values 1 '{"code-audit-frontend":1}' 0
  # shellcheck disable=SC2059  # the caller supplies the format on purpose
  printf "$format" "$@" > "$TEMPORARY_DIRECTORY/in.md"
  rm -f "$TEMPORARY_DIRECTORY/out.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 1 ] || { printf 'status %s: %s\n' "$status" "$output" >&2; return 1; }
  [ ! -e "$TEMPORARY_DIRECTORY/out.md" ] || return 1
  [ -n "$output" ]
}

@test "refuses: a malformed marker body exits 1 with no output file" {
  printf 'case: %s\n' 'two start markers' >&2
  assert_refused '%s\nold\n%s\n%s\n' "$START" "$END" "$START"
  printf 'case: %s\n' 'two end markers' >&2
  assert_refused '%s\nold\n%s\n%s\n' "$START" "$END" "$END"
  printf 'case: %s\n' 'two balanced sections, so only the duplicate check can stop it' >&2
  assert_refused '%s\nold\n%s\nmid\n%s\nold2\n%s\n' "$START" "$END" "$START" "$END"
  printf 'case: %s\n' 'a start marker with no end' >&2
  assert_refused 'text\n%s\nmore\n' "$START"
  printf 'case: %s\n' 'an end marker with no start' >&2
  assert_refused 'text\n%s\nmore\n' "$END"
  printf 'case: %s\n' 'the end marker before the start' >&2
  assert_refused '%s\nmid\n%s\n' "$END" "$START"
  printf 'case: %s\n' 'a marker inside a backtick fence' >&2
  assert_refused 'intro\n```\n%s\nold\n%s\n```\n' "$START" "$END"
  printf 'case: %s\n' 'a marker inside a tilde fence' >&2
  assert_refused 'intro\n~~~\n%s\nold\n%s\n~~~\n' "$START" "$END"
  printf 'case: %s\n' 'a marker inside an unterminated fence' >&2
  assert_refused 'intro\n```md\n%s\nold\n%s\n' "$START" "$END"
  printf 'case: %s\n' 'one marker fenced even when the other is not' >&2
  assert_refused '%s\nold\n```\n%s\n```\n' "$START" "$END"
  printf 'case: %s\n' 'a marker that shares its line with other text' >&2
  assert_refused 'see %s\nold\n%s\n' "$START" "$END"
}

@test "a fence that has closed before the markers does not refuse" {
  values 1 '{"code-audit-frontend":1}' 0
  printf 'text\n```\ncode\n```\n%s\nold\n%s\n' "$START" "$END" > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  outside_equal "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
}

# ---------------------------------------------------------------------------
# Light reviews clause
# ---------------------------------------------------------------------------

# values_with_light <light-json>: values with a fixed total and the given light object.
values_with_light() {
  printf '{"total":3,"members":{"code-audit-frontend":3},"grants":1,"light":%s}\n' "$1" > "$TEMPORARY_DIRECTORY/values.json"
}

@test "light: counts render as a clause sorted by member, between the members and the grants" {
  values_with_light '{"code-audit-maintainer-shell":1,"code-audit-frontend":2}'
  : > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  grep -qxF 'Total rounds: 3; per member: code-audit-frontend 3; light reviews: code-audit-frontend 2, code-audit-maintainer-shell 1; human grants: 1; budget grants: 0; automatic grants: 0.' "$TEMPORARY_DIRECTORY/out.md"
}

@test "budget: budget grants render right after an unchanged human grants count, 0 when absent, and a bad count is refused" {
  : > "$TEMPORARY_DIRECTORY/in.md"
  printf '{"total":4,"members":{"code-audit-frontend":4},"grants":1,"budget_grants":1}\n' > "$TEMPORARY_DIRECTORY/values.json"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  grep -qxF 'Total rounds: 4; per member: code-audit-frontend 4; human grants: 1; budget grants: 1; automatic grants: 0.' "$TEMPORARY_DIRECTORY/out.md"
  printf '{"total":4,"members":{"code-audit-frontend":4},"grants":0}\n' > "$TEMPORARY_DIRECTORY/values.json"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/absent.md"
  [ "$status" -eq 0 ]
  grep -qxF 'Total rounds: 4; per member: code-audit-frontend 4; human grants: 0; budget grants: 0; automatic grants: 0.' "$TEMPORARY_DIRECTORY/absent.md"
  printf '{"total":4,"members":{},"grants":0,"budget_grants":-1}\n' > "$TEMPORARY_DIRECTORY/values.json"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/bad.md"
  [ "$status" -eq 2 ]
}

@test "light and quick: an empty object or all-zero counts render the line without the clause" {
  printf 'case: %s\n' 'light: an empty object and all-zero counts render exactly the line without the key' >&2
  values 3 '{"code-audit-frontend":3}' 1
  : > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/without.md"
  [ "$status" -eq 0 ]
  values_with_light '{}'
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/empty.md"
  [ "$status" -eq 0 ]
  values_with_light '{"code-audit-frontend":0,"code-audit-maintainer-shell":0}'
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/zeros.md"
  [ "$status" -eq 0 ]
  cmp -s "$TEMPORARY_DIRECTORY/without.md" "$TEMPORARY_DIRECTORY/empty.md"
  cmp -s "$TEMPORARY_DIRECTORY/without.md" "$TEMPORARY_DIRECTORY/zeros.md"
  grep -qF 'light reviews' "$TEMPORARY_DIRECTORY/without.md" && return 1
  grep -qxF 'Total rounds: 3; per member: code-audit-frontend 3; human grants: 1; budget grants: 0; automatic grants: 0.' "$TEMPORARY_DIRECTORY/without.md"
  printf 'case: %s\n' 'quick: an empty object and all-zero counts render exactly the line without the key' >&2
  values 0 '{}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/without.md"
  [ "$status" -eq 0 ]
  values_with_quick '"quick":{}'
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/empty.md"
  [ "$status" -eq 0 ]
  values_with_quick '"quick":{"code-audit-frontend":0}'
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/zeros.md"
  [ "$status" -eq 0 ]
  cmp -s "$TEMPORARY_DIRECTORY/without.md" "$TEMPORARY_DIRECTORY/empty.md"
  cmp -s "$TEMPORARY_DIRECTORY/without.md" "$TEMPORARY_DIRECTORY/zeros.md"
  grep -qF 'quick review' "$TEMPORARY_DIRECTORY/without.md" && return 1
  true
}

@test "light: a body without the clause round-trips unchanged when the new values carry no light key" {
  values 3 '{"code-audit-frontend":3}' 1
  printf 'Intro\n\n%s\n## Audit rounds\n\nTotal rounds: 3; per member: code-audit-frontend 3; human grants: 1; budget grants: 0; automatic grants: 0.\n%s\n\nTail\n' \
    "$START" "$END" > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  cmp -s "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
}

@test "light: a later write with no light counts drops a clause an earlier write rendered" {
  printf 'Body\n' > "$TEMPORARY_DIRECTORY/in.md"
  values_with_light '{"code-audit-frontend":2}'
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/once.md"
  [ "$status" -eq 0 ]
  grep -qF 'light reviews: code-audit-frontend 2;' "$TEMPORARY_DIRECTORY/once.md"
  values 3 '{"code-audit-frontend":3}' 1
  record_offline "$TEMPORARY_DIRECTORY/once.md" "$TEMPORARY_DIRECTORY/twice.md"
  [ "$status" -eq 0 ] || { printf 'status %s: %s\n' "$status" "$output" >&2; return 1; }
  grep -qF 'light reviews' "$TEMPORARY_DIRECTORY/twice.md" && return 1
  true
}

# ---------------------------------------------------------------------------
# Quick review clause
# ---------------------------------------------------------------------------

# values_with_quick <extra-json-object-fields>: values with a fixed total and the given extra keys.
values_with_quick() {
  printf '{"total":0,"members":{},"grants":0,%s}\n' "$1" > "$TEMPORARY_DIRECTORY/values.json"
}

@test "quick: a quick-only input renders the quick clause and no light reviews clause" {
  values_with_quick '"quick":{"code-audit-frontend":1}'
  : > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  grep -qxF 'Total rounds: 0; per member: none; quick review, no full member: code-audit-frontend; human grants: 0; budget grants: 0; automatic grants: 0.' "$TEMPORARY_DIRECTORY/out.md"
  grep -qF 'light reviews' "$TEMPORARY_DIRECTORY/out.md" && return 1
  true
}

@test "quick: members sort by name and follow the light reviews clause" {
  values_with_quick '"light":{"code-audit-frontend":2},"quick":{"code-audit-maintainer-shell":1,"code-audit-frontend":1}'
  : > "$TEMPORARY_DIRECTORY/in.md"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  grep -qxF 'Total rounds: 0; per member: none; light reviews: code-audit-frontend 2; quick review, no full member: code-audit-frontend, code-audit-maintainer-shell; human grants: 0; budget grants: 0; automatic grants: 0.' "$TEMPORARY_DIRECTORY/out.md"
}

# ---------------------------------------------------------------------------
# Input validation: exit 2
# ---------------------------------------------------------------------------

assert_usage() {
  # $1 values JSON text, rest of the args appended to the call
  local json="$1"
  shift
  printf '%s\n' "$json" > "$TEMPORARY_DIRECTORY/values.json"
  : > "$TEMPORARY_DIRECTORY/in.md"
  rm -f "$TEMPORARY_DIRECTORY/out.md"
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json" --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md" "$@"
  [ "$status" -eq 2 ] || { printf 'status %s: %s\n' "$status" "$output" >&2; return 1; }
  [ ! -e "$TEMPORARY_DIRECTORY/out.md" ]
}

@test "invalid: values and arguments are refused" {
  printf 'case: %s\n' 'a negative total' >&2
  assert_usage '{"total":-1,"members":{"code-audit-frontend":1},"grants":0}'
  printf 'case: %s\n' 'a non-integer grant' >&2
  assert_usage '{"total":1,"members":{"code-audit-frontend":1},"grants":1.5}'
  printf 'case: %s\n' 'a string where an integer belongs' >&2
  assert_usage '{"total":"3","members":{"code-audit-frontend":1},"grants":0}'
  printf 'case: %s\n' 'a member name that is a command' >&2
  assert_usage '{"total":1,"members":{"rm -rf":1},"grants":0}'
  printf 'case: %s\n' 'a member name carrying an embedded newline' >&2
  assert_usage '{"total":1,"members":{"code-audit-a\nrm":1},"grants":0}'
  printf 'case: %s\n' 'a negative member count' >&2
  assert_usage '{"total":1,"members":{"code-audit-frontend":-2},"grants":0}'
  printf 'case: %s\n' 'a missing key and an extra key' >&2
  assert_usage '{"total":1,"members":{"code-audit-frontend":1}}'
  assert_usage '{"total":1,"members":{},"grants":0,"extra":1}'
  printf 'case: %s\n' 'a light key that is not a code-audit member, a negative count, a non-object, or a non-integer' >&2
  assert_usage '{"total":1,"members":{},"grants":0,"light":{"rm -rf":1}}'
  assert_usage '{"total":1,"members":{},"grants":0,"light":{"audit-light-reviewer":1}}'
  assert_usage '{"total":1,"members":{},"grants":0,"light":{"code-audit-frontend":-1}}'
  assert_usage '{"total":1,"members":{},"grants":0,"light":{"code-audit-frontend":1.5}}'
  assert_usage '{"total":1,"members":{},"grants":0,"light":{"code-audit-a\nrm":1}}'
  assert_usage '{"total":1,"members":{},"grants":0,"light":[1]}'
  assert_usage '{"total":1,"members":{},"grants":0,"light":null}'
  printf 'case: %s\n' 'a quick key that is not a code-audit member, a negative count, a non-object, or a non-integer' >&2
  assert_usage '{"total":0,"members":{},"grants":0,"quick":{"rm -rf":1}}'
  assert_usage '{"total":0,"members":{},"grants":0,"quick":{"audit-light-reviewer":1}}'
  assert_usage '{"total":0,"members":{},"grants":0,"quick":{"code-audit-frontend":-1}}'
  assert_usage '{"total":0,"members":{},"grants":0,"quick":{"code-audit-frontend":1.5}}'
  assert_usage '{"total":0,"members":{},"grants":0,"quick":{"code-audit-frontend":"1"}}'
  assert_usage '{"total":0,"members":{},"grants":0,"quick":{"code-audit-a\nrm":1}}'
  assert_usage '{"total":0,"members":{},"grants":0,"quick":[1]}'
  assert_usage '{"total":0,"members":{},"grants":0,"quick":null}'
  printf 'case: %s\n' 'not JSON at all' >&2
  assert_usage 'not json'
  printf 'case: %s\n' '--pr 12a' >&2
  values 1 '{"code-audit-frontend":1}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  run bash "$SCRIPT" --pr 12a --values-json "$TEMPORARY_DIRECTORY/values.json" --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 2 ]
  [ ! -e "$TEMPORARY_DIRECTORY/out.md" ]
  printf 'case: %s\n' '--repo a/b;c' >&2
  values 1 '{"code-audit-frontend":1}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  run bash "$SCRIPT" --pr 12 --repo 'a/b;c' --values-json "$TEMPORARY_DIRECTORY/values.json" --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 2 ]
  [ ! -e "$TEMPORARY_DIRECTORY/out.md" ]
  printf 'case: %s\n' 'flag combinations that name no single source of values' >&2
  values 1 '{"code-audit-frontend":1}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  run bash "$SCRIPT" --pr 12 --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 2 ]
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json" --body-in "$TEMPORARY_DIRECTORY/in.md"
  [ "$status" -eq 2 ]
  printf 'case: %s\n' 'the removed CI-computed flags are unknown arguments' >&2
  values 1 '{"code-audit-frontend":1}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  run bash "$SCRIPT" --pr 12 --from-ci --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 2 ]
  grep -qF "unknown argument: --from-ci" <<<"$output"
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json" --current-sha aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 2 ]
  grep -qF "unknown argument: --current-sha" <<<"$output"
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json" --current-audited true --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 2 ]
  [ ! -e "$TEMPORARY_DIRECTORY/out.md" ]
}

# ---------------------------------------------------------------------------
# gh stub: fixture JSON in, argv out
# ---------------------------------------------------------------------------

make_stub() {
  STUB="$TEMPORARY_DIRECTORY/stub"
  mkdir -p "$STUB/bin"
  : > "$STUB/argv.log"
  cat > "$STUB/bin/gh" <<'STUBEOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_DIRECTORY/argv.log"
[ -z "${STUB_FAIL:-}" ] || exit 1
case "$1 $2" in
  "pr view")
    cat "$STUB_DIRECTORY/body.txt"; printf '\n'
    ;;
  "pr edit")
    [ -z "${STUB_FAIL_EDIT:-}" ] || exit 1
    previous_argument=""
    for argument in "$@"; do
      [ "$previous_argument" = "--body-file" ] && cp "$argument" "$STUB_DIRECTORY/edited.md"
      previous_argument="$argument"
    done
    ;;
  *) exit 1 ;;
esac
STUBEOF
  chmod +x "$STUB/bin/gh"
  export STUB_DIRECTORY="$STUB"
  PATH="$STUB/bin:$PATH"
}

# ---------------------------------------------------------------------------
# Body travels by file, never by argv
# ---------------------------------------------------------------------------

@test "gh mode: the body goes through --body-file and its text never reaches an argv" {
  make_stub
  printf 'ZZBODYTOKENZZ line one\n\n%s\nold\n%s\ntail ZZTAILTOKENZZ\n' "$START" "$END" > "$STUB/body.txt"
  values 2 '{"code-audit-frontend":2}' 0
  run bash "$SCRIPT" --pr 12 --repo o/r --values-json "$TEMPORARY_DIRECTORY/values.json"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  grep -q -- '--body-file' "$STUB/argv.log"
  grep -q -- 'pr edit 12 --repo o/r' "$STUB/argv.log"
  grep -q 'ZZBODYTOKENZZ' "$STUB/argv.log" && return 1
  grep -q 'ZZTAILTOKENZZ' "$STUB/argv.log" && return 1
  grep -q 'Audit rounds' "$STUB/argv.log" && return 1
  grep -q 'ZZBODYTOKENZZ' "$STUB/edited.md"
  grep -q 'ZZTAILTOKENZZ' "$STUB/edited.md"
  parse_section "$STUB/edited.md" > "$TEMPORARY_DIRECTORY/parsed"
  [ "$(cat "$TEMPORARY_DIRECTORY/parsed")" = "2 0 code-audit-frontend=2" ]
}

@test "gh mode: the body read back from gh is not given a stray trailing newline" {
  make_stub
  printf 'exact body' > "$STUB/body.txt"
  values 1 '{"code-audit-frontend":1}' 0
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json"
  [ "$status" -eq 0 ]
  [ "$(sed -n 1p "$STUB/edited.md")" = 'exact body' ]
  [ "$(sed -n 2p "$STUB/edited.md")" = '' ]
  [ "$(sed -n 3p "$STUB/edited.md")" = "$START" ]
}

@test "gh mode: a malformed body edits nothing" {
  make_stub
  printf '%s\nonly a start\n' "$START" > "$STUB/body.txt"
  values 1 '{"code-audit-frontend":1}' 0
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json"
  [ "$status" -eq 1 ]
  grep -q 'pr edit' "$STUB/argv.log" && return 1
  [ ! -e "$STUB/edited.md" ]
}

@test "gh mode: a failing pr edit exits 1 after the body was read" {
  make_stub
  printf 'body\n' > "$STUB/body.txt"
  values 1 '{"code-audit-frontend":1}' 0
  run env STUB_FAIL_EDIT=1 bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json"
  [ "$status" -eq 1 ]
  grep -q 'pr view' "$STUB/argv.log"
  grep -q 'pr edit' "$STUB/argv.log"
}

# render_review <review-json>: offline render of values carrying that review
# object into $TEMPORARY_DIRECTORY/out.md; leaves the exit status in $status.
render_review() {
  printf '{"total":1,"members":{},"grants":0,"review":%s}\n' "$1" > "$TEMPORARY_DIRECTORY/values.json"
  : > "$TEMPORARY_DIRECTORY/in.md"
  rm -f "$TEMPORARY_DIRECTORY/out.md"
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json" \
    --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md"
}

# review_refused <review-json>: exit 2 and no body written.
review_refused() {
  render_review "$1"
  [ "$status" -eq 2 ] || return 1
  [ ! -e "$TEMPORARY_DIRECTORY/out.md" ]
}

@test "review: values with no review key render the line byte-identical to before" {
  values 1 '{}' 0
  : > "$TEMPORARY_DIRECTORY/in.md"
  run bash "$SCRIPT" --pr 12 --values-json "$TEMPORARY_DIRECTORY/values.json" \
    --body-in "$TEMPORARY_DIRECTORY/in.md" --body-out "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  [ "$(sed -n 4p "$TEMPORARY_DIRECTORY/out.md")" = 'Total rounds: 1; per member: none; human grants: 0; budget grants: 0; automatic grants: 0.' ]
}

@test "review: a ran result renders its counts, denials and the estimated session cost" {
  render_review '{"outcome":"ran","added":12,"kept":9,"dropped":2,"unaccounted":1,"merged":1,"fixed":7,"kept_by_disposition":{"fixed":7,"waived":0,"filed":1,"accepted":0,"diverted":0,"requirement-decided":0,"reversal-decided":0,"open":1},"denials":2,"denial_tools":["Bash","Read"],"cost":2.08,"level":"high","model":"claude-opus-4-1","claude_version":"2.1.3"}'
  [ "$status" -eq 0 ]
  [ "$(sed -n 4p "$TEMPORARY_DIRECTORY/out.md")" = 'Total rounds: 1; per member: none; human grants: 0; budget grants: 0; automatic grants: 0; code review: ran; added 12, kept 9, dropped 2, unaccounted 1, merged 1, fixed 7; denials 2 (Bash, Read); estimated cost $2.08 for the review session only.' ]
}

@test "review: ran, clean and ran, no findings render without finding counts" {
  render_review '{"outcome":"ran, clean","cost":1.45}'
  [ "$status" -eq 0 ]
  [ "$(sed -n 4p "$TEMPORARY_DIRECTORY/out.md")" = 'Total rounds: 1; per member: none; human grants: 0; budget grants: 0; automatic grants: 0; code review: ran, clean; estimated cost $1.45 for the review session only.' ]
  render_review '{"outcome":"ran, no findings","denials":3,"denial_tools":["Bash"],"cost":1.02}'
  [ "$status" -eq 0 ]
  [ "$(sed -n 4p "$TEMPORARY_DIRECTORY/out.md")" = 'Total rounds: 1; per member: none; human grants: 0; budget grants: 0; automatic grants: 0; code review: ran, no findings, 3 denials (Bash); estimated cost $1.02 for the review session only.' ]
}

@test "review: not run and not needed render outcome, reason and cost, with no counts" {
  render_review '{"outcome":"not run","reason":"timed out","cost":"unknown"}'
  [ "$status" -eq 0 ]
  [ "$(sed -n 4p "$TEMPORARY_DIRECTORY/out.md")" = 'Total rounds: 1; per member: none; human grants: 0; budget grants: 0; automatic grants: 0; code review: not run: timed out; estimated cost unknown.' ]
  render_review '{"outcome":"not run","reason":"no record","cost":"none"}'
  [ "$(sed -n 4p "$TEMPORARY_DIRECTORY/out.md")" = 'Total rounds: 1; per member: none; human grants: 0; budget grants: 0; automatic grants: 0; code review: not run: no record; cost none.' ]
  render_review '{"outcome":"not needed","reason":"release branch","cost":"none"}'
  [ "$(sed -n 4p "$TEMPORARY_DIRECTORY/out.md")" = 'Total rounds: 1; per member: none; human grants: 0; budget grants: 0; automatic grants: 0; code review: not needed: release branch; cost none.' ]
}

@test "review: an unknown reason, a free-text field, a pending outcome, a bad model and counts on a not run all exit 2" {
  review_refused '{"outcome":"not run","reason":"the child said hello","cost":"none"}'
  review_refused '{"outcome":"ran, clean","cost":1,"note":"free text"}'
  review_refused '{"outcome":"pending","cost":"none"}'
  review_refused '{"outcome":"ran, clean","cost":1,"model":"two words"}'
  review_refused '{"outcome":"not run","reason":"timed out","added":2,"cost":"none"}'
  review_refused '{"outcome":"not run","cost":"none"}'
  review_refused '{"outcome":"ran, clean","cost":1,"denial_tools":["rm -rf"]}'
}

# automatic_units_state <automatic-count>: a branch state with one human grant, a
# pre-change unit (no `automatic` key) and <automatic-count> units marked automatic.
automatic_units_state() {
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  alf_init
  alf_branch feat/automatic
  alf_fill f.txt 3 feature
  alf_commit "round 1"
  alf_add_round '["code-audit-frontend"]'
  alf_add_checkpoint 1 allowance
  alf_add_answer 1 grant 2
  # shellcheck disable=SC2016
  alf_state_edit '.history.units = ([{unit: 1, start_round: 1, k: 3, through_round: 3, after_checkpoint: 1, admitted_on: "grant"}]
    + [range(0; $automatic_count) | {unit: (. + 2), start_round: 1, k: 3, through_round: 3, after_checkpoint: 1, admitted_on: "context", automatic: true}])' \
    --argjson automatic_count "$1"
}

@test "audit rounds record: automatic grants are counted from record-values apart from human and budget grants" {
  local values_output
  : > "$TEMPORARY_DIRECTORY/in.md"
  automatic_units_state 2
  values_output="$(bash "$REPO_ROOT/.gaia/scripts/audit-loop-eval.sh" record-values --root "$ALF_ROOT")"
  [ "$(printf '%s' "$values_output" | jq -r '[.grants, .automatic_grants, (.budget_grants // 0)] | join(",")')" = "1,2,0" ]
  printf '%s\n' "$values_output" > "$TEMPORARY_DIRECTORY/values.json"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/out.md"
  [ "$status" -eq 0 ]
  grep -qE 'human grants: 1; budget grants: 0; automatic grants: 2[.;]' "$TEMPORARY_DIRECTORY/out.md"
  # Only the pre-change unit left: it counts 0, the key is left out, and the line reads 0.
  alf_state_edit '.history.units |= map(select(.automatic != true))'
  values_output="$(bash "$REPO_ROOT/.gaia/scripts/audit-loop-eval.sh" record-values --root "$ALF_ROOT")"
  [ "$(printf '%s' "$values_output" | jq 'has("automatic_grants")')" = false ]
  printf '%s\n' "$values_output" > "$TEMPORARY_DIRECTORY/values.json"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/zero.md"
  grep -qE 'human grants: 1; budget grants: 0; automatic grants: 0[.;]' "$TEMPORARY_DIRECTORY/zero.md"
  # Beside a code-review clause the count sits right after the budget count.
  printf '{"total":1,"members":{},"grants":0,"automatic_grants":1,"review":{"outcome":"ran, clean","cost":1.45}}\n' > "$TEMPORARY_DIRECTORY/values.json"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/review.md"
  [ "$status" -eq 0 ]
  grep -qF 'budget grants: 0; automatic grants: 1; code review: ran, clean; ' "$TEMPORARY_DIRECTORY/review.md"
  # A negative count is refused like a bad budget count.
  printf '{"total":1,"members":{},"grants":0,"automatic_grants":-1}\n' > "$TEMPORARY_DIRECTORY/values.json"
  record_offline "$TEMPORARY_DIRECTORY/in.md" "$TEMPORARY_DIRECTORY/bad.md"
  [ "$status" -eq 2 ]
}
