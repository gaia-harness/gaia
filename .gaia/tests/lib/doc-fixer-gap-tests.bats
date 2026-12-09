#!/usr/bin/env bats
#
# Doc-conformance suite for the evaluator lenses that flag tests catching
# nothing: a static constant checked against its own value, a boundary call
# count as the sole assertion, and one shared error mapping pinned again per
# caller. A model executes these passages, so an edit that drops one clause
# would ship silently.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  EVALUATOR_REL=".claude/agents/worthiness-evaluator.md"
}

# ---------- helpers ----------

# range_of <file> <start> <end>: the lines from the first start match up to,
# not including, the first end match after it.
range_of() {
  awk -v start="$2" -v stop="$3" '
    !inside && index($0, start) { inside = 1; print; next }
    inside && index($0, stop) { exit }
    inside { print }' "$1"
}

# joined <text>: the text on one line, so a wrapped sentence matches whole.
joined() {
  printf '%s\n' "$1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | tr '\n' ' '
}

# in_order <text> <anchor>...: every anchor appears, each after the one before.
in_order() {
  local rest="$1" anchor after
  shift
  for anchor in "$@"; do
    after="${rest#*"$anchor"}"
    if [ "$after" = "$rest" ]; then
      printf 'anchor missing or out of order: %s\n' "$anchor" >&2
      return 1
    fi
    rest="$after"
  done
}

need_text() {
  [ -n "$2" ] || { printf 'region not found: %s\n' "$1" >&2; return 1; }
}

green() {
  run "$1" "$REPO_ROOT"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}

# ---------- checks ----------

check_evaluator_lenses() {
  local honesty worthiness
  honesty="$(joined "$(range_of "$1/$EVALUATOR_REL" '### Axis 1: HONESTY' '### Axis 2: WORTHINESS')")"
  need_text 'honesty axis' "$honesty" || return 1
  in_order "$honesty" \
    'checking a static constant against its own value) can never fail' \
    '`toHaveBeenCalled` or a count of requests to a boundary (how many times `GET /me` ran) as the sole assertion' || return 1
  worthiness="$(joined "$(range_of "$1/$EVALUATOR_REL" '### Axis 2: WORTHINESS' '### Worth criteria for a strict test')")"
  need_text 'worthiness axis' "$worthiness" || return 1
  in_order "$worthiness" \
    '**One test per shared mapping.**' \
    'one test of that mapping covers it.' \
    'A test that pins the same mapping again for another caller is redundant' \
    'unless that caller maps differently.' || return 1
}

# ---------- tests ----------

@test "the evaluator flags constant checks, boundary call counts and a shared mapping pinned per caller" {
  green check_evaluator_lenses
}
