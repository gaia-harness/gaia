#!/usr/bin/env bats
#
# Doc-conformance suite for the plan self-check instructions: the planner runs
# the plan check on its own folder before every return and clears each
# self-check flag, and the test stage never touches a waiver line.
#
# Assertion style: .claude/rules/bats-assertions.md.

# shellcheck disable=SC2016 # the pinned literals carry backticks as literal Markdown

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  PLANNER_MD="$REPO_ROOT/.claude/skills/gaia/references/plan/planner.md"
  STAGE_MD="$REPO_ROOT/.claude/skills/gaia/references/test-stage.md"
  LIB_HEADER='.gaia/scripts/spec/plan-self-check-lib.sh'
}

# has <file> <literal>: the file holds the literal.
has() {
  grep -qF -- "$2" "$1"
}

@test "the planner runs the plan check before every return, first plan, correction re-spawn and handoff resume alike, returns only after a pass, and fixes or waives each self-check flag, pointing at the self-check lib header" {
  has "$PLANNER_MD" 'bash .gaia/scripts/spec/plan-verify.sh {PLAN_DIR} --spec {SPEC_PATH}' || return 1
  has "$PLANNER_MD" 'return only once it passes, on every return: a first plan, a `Correction` re-spawn and a planner resumed from a handoff' || return 1
  has "$PLANNER_MD" 'either fix the plan or write one waiver line in the README'\''s `## Audit notes`' || return 1
  has "$PLANNER_MD" 'creating that heading with the first waiver' || return 1
  has "$PLANNER_MD" "$LIB_HEADER" || return 1
  has "$PLANNER_MD" "the task doc's \`## Read first\` section" || return 1
  has "$PLANNER_MD" 'carries the `(new)` marker directly after its path' || return 1
}

@test "the test stage marks a new test file (new), never writes, edits or removes a self-check waiver line, and halts on a flag its one fix does not clear" {
  has "$STAGE_MD" "$LIB_HEADER" || return 1
  has "$STAGE_MD" 'carries the `(new)` marker' || return 1
  has "$STAGE_MD" 'The stage never writes, edits or removes a self-check waiver line' || return 1
  has "$STAGE_MD" 'a flag its one fix does not clear halts the stage like any other failure' || return 1
}
