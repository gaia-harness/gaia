#!/usr/bin/env bats
#
# Doc-conformance suite for the merge-or-hold question: user-questions.md
# states the situational merge rule and keeps merging over unanswered audit
# residuals among the never-Recommended options.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  RULE_REL=".claude/rules/user-questions.md"
}

has() {
  case "$1" in
    *"$2"*) return 0 ;;
  esac
  printf 'missing text: %s\n' "$2" >&2
  return 1
}

@test "the rule states the situational merge rule and never recommends merging over unanswered residuals" {
  local never
  never="$(grep -F -- '- **Never recommend widening your own authority.**' "$REPO_ROOT/$RULE_REL")"
  [ -n "$never" ] || { printf 'region not found: never-Recommended bullet\n' >&2; return 1; }
  has "$never" 'merging over audit residuals the late pass'"'"'s review list (`.claude/skills/gaia/references/worthiness-step.md`) asks about while no human has answered it'
  has "$(cat "$REPO_ROOT/$RULE_REL")" 'A merge-or-hold question recommends merging when the merge is ready, and holding only for a reason it names in that option'"'"'s description'
}
