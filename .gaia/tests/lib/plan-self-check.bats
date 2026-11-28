#!/usr/bin/env bats
#
# .gaia/scripts/spec/plan-verify.sh self-check journey: a plan whose parallel
# tasks declare one file and whose task names an absent file fails the plan
# check; marking the absent file (new) clears one flag, a reasoned README
# waiver clears the other, and the check then passes. Only the journey's exit
# codes are asserted; the flag text and each rule's cases live in
# plan-self-check-rules.bats.
#
# Assertion style follows .claude/rules/bats-assertions.md.

# shellcheck disable=SC2016 # fixture text carries literal backticks
bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT_REAL="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  TREE="$BATS_TEST_TMPDIR/tree"
  PLAN="$BATS_TEST_TMPDIR/plan"
  mkdir -p "$TREE/.gaia/scripts" "$TREE/src" "$PLAN"
  cp -R "$REPO_ROOT_REAL/.gaia/scripts/spec" "$TREE/.gaia/scripts/spec"
  cp "$REPO_ROOT_REAL/.gaia/scripts/machine-local-ref-lib.sh" "$TREE/.gaia/scripts/"
  mkdir -p "$TREE/.claude/skills/gaia/references/plan"
  cp "$REPO_ROOT_REAL/.claude/skills/gaia/references/plan/orchestrator-template.md" "$TREE/.claude/skills/gaia/references/plan/"
  git -C "$TREE" init -q
  printf 'shared\n' >"$TREE/src/shared.txt"
  git -C "$TREE" add -- src/shared.txt
}

# task <stem> <Files to touch bullet>...: a task doc listing each bullet.
task() {
  local stem="$1" bullet
  shift
  {
    printf '# Task\n\n## Files to touch\n\n'
    for bullet in "$@"; do printf -- '- %s\n' "$bullet"; done
  } >"$PLAN/$stem.md"
}

# render_orchestrator: ORCHESTRATOR.md and KICKOFF.md from the real template and a minimal parts file.
render_orchestrator() {
  {
    printf '## Title\n\nSelf-check journey\n\nType: feat\nSlug: self check\n\n'
    printf '## Phase loop\n\nRun each phase.\n\n'
    printf '## Phase entries\n\n**Phase 1, base**\n\n**Phase 2, parallel**\n\n'
    printf '## Kickoff goal\n\nProve the journey.\n\n## Kickoff outline\n\nTwo phases.\n'
  } >"$PLAN/orchestrator-parts.md"
  bash "$TREE/.gaia/scripts/spec/orchestrator-render.sh" "$PLAN" --parts "$PLAN/orchestrator-parts.md" --audit unset --branch self-check
}

# readme <trailing text>: the plan README, its phase table then the text.
readme() {
  printf '# Plan\n\n| Phase | Tasks |\n|---|---|\n| Phase 1 | `task-base` |\n| Phase 2 | `task-one`, `task-two` |\n%s' "$1" >"$PLAN/README.md"
}

verify() {
  run bash "$TREE/.gaia/scripts/spec/plan-verify.sh" "$PLAN"
}

@test "a plan with an overlap and an unmarked absent path fails until one is fixed and the other waived" {
  task task-base 'src/shared.txt'
  task task-one 'src/shared.txt' 'src/created.txt'
  task task-two 'src/shared.txt'
  readme ''
  render_orchestrator
  verify
  [ "$status" -eq 1 ]

  # Marking the absent file (new) fixes it; the overlap still fails the check.
  task task-one 'src/shared.txt' 'src/created.txt (new)'
  verify
  [ "$status" -eq 1 ]

  # A waiver with a reason clears the overlap.
  readme "$(printf '\n## Audit notes\n\n- self-check waiver: same-phase-overlap phase-2 src/shared.txt: the tasks edit disjoint sections\n')"
  verify
  [ "$status" -eq 0 ]
}
