#!/usr/bin/env bats
#
# Doc-conformance for the plan review's fix step: the clustered apply step in
# .claude/skills/gaia/references/plan/decomposition-audit.md (4.6b), the plan
# fixer prompt beside it, and the planner's self-check wording.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  AUDIT="$ROOT/.claude/skills/gaia/references/plan/decomposition-audit.md"
  FIXER="$ROOT/.claude/skills/gaia/references/plan/plan-fixer.md"
  PLANNER="$ROOT/.claude/skills/gaia/references/plan/planner.md"
}

# step <n>: the text of numbered 4.6b step <n>, through the line before the next one.
step() {
  awk -v n="$1" '
    /^## 4\.6b/ { in_apply = 1 }
    in_apply && $0 ~ "^" n "\\. " { on = 1; print; next }
    on && /^[0-9]+\. / { exit }
    on && /^$/ { exit }
    on { print }
  ' "$AUDIT"
}

# has <text> <phrase>: fixed-string match with line breaks folded to spaces.
has() {
  printf '%s' "$1" | tr '\n' ' ' | grep -qF -- "$2"
}

# interactive: the Interactive paragraph, to the next blank line.
interactive() {
  awk '/^\*\*Interactive:\*\*/ { on = 1 } on && /^$/ { exit } on { print }' "$AUDIT"
}

@test "4.6b dispatches no fixer before a re-spawn's plan check passes and the clusters are checked again against the re-spawned folder, a refusal there is corrected by re-pointing the cluster before any fixer runs, and a plan-check failure there goes through step 4.5" {
  local text
  text="$(step 5)"
  [ -n "$text" ]
  has "$text" 'run step 4.5 on the result' || return 1
  has "$text" "A plan-check failure there goes through step 4.5's handling, and no fixer runs" || return 1
  has "$text" 'run the cluster check again against the re-spawned folder' || return 1
  has "$text" 'is corrected by re-pointing the cluster, before any fixer runs' || return 1
  has "$text" 'No fixer is dispatched before the re-spawn' || return 1
  true
}

@test "4.6b runs the drop check after the merge and the plan check last, corrects each once, never writes a waiver line, and a second plan-check failure stops at the plan-files question" {
  local merge_line drop_line check_line
  merge_line="$(grep -n 'plan-fix-merge.mjs --clusters' "$AUDIT" | head -1 | cut -d: -f1)"
  drop_line="$(grep -n 'drop-check.mjs --mode plan' "$AUDIT" | head -1 | cut -d: -f1)"
  check_line="$(grep -n "^11\. Run the plan check" "$AUDIT" | head -1 | cut -d: -f1)"
  [ -n "$merge_line" ] && [ -n "$drop_line" ] && [ -n "$check_line" ]
  [ "$merge_line" -lt "$drop_line" ] || return 1
  [ "$drop_line" -lt "$check_line" ] || return 1
  has "$(step 10)" 'correct the fixes and the edits once and run it again' || return 1
  has "$(step 11)" 'this thread fixes the plan once, and never writes, edits or removes a `- self-check waiver:` line' || return 1
  has "$(step 11)" "a second failure stops at step 4.5's plan-files question" || return 1
  true
}

@test "the interactive review prints one item per cluster with a critical or major finding and every grouped finding's evidence, lists every self-check waiver line, applies minor-only clusters by default and re-clusters a split cluster" {
  local text
  text="$(interactive)"
  [ -n "$text" ]
  has "$text" 'one review item per cluster holding at least one critical or major finding' || return 1
  has "$text" "every grouped finding's \`Evidence\` under one recommendation" || return 1
  has "$text" 'list every `- self-check waiver:` line in the README before the question' || return 1
  has "$text" 'A cluster of only minor findings is applied by default, with no item' || return 1
  has "$text" 'a split cluster is re-clustered (the clusters file rewritten) before the cluster check' || return 1
  true
}

@test "4.6b states the graph-only re-spawn on the correction file, fixers only after its plan check, Sonnet fixers from the fixer prompt file and one re-dispatch of a missing or malformed entries file, and planner.md states that the README gains Audit notes with the first waiver and that the task doc carries Read first" {
  local step5 step7
  step5="$(step 5)"
  step7="$(step 7)"
  has "$step5" 'When it printed `respawn\tyes`, re-spawn the planner' || return 1
  has "$step5" 'its `Correction` input set to `<PLAN_DIR>/review/correction.json`' || return 1
  has "$step7" 'one `general-purpose` Agent per batch line, all in one message, `model: "sonnet"`' || return 1
  has "$step7" 'plan-fixer.md` whole and follow it' || return 1
  has "$step7" 'A missing or malformed entries file remakes that batch folder from the snapshot, re-clears the file and re-dispatches that batch once' || return 1
  grep -qF -- 'decomposition-audit.md` 4.6b dispatches it with `model: "sonnet"`' "$FIXER" || return 1
  grep -qF -- "creating that heading with the first waiver" "$PLANNER" || return 1
  grep -qF -- "as the task doc's \`## Read first\` section" "$PLANNER" || return 1
  true
}
