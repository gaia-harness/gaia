#!/usr/bin/env bats

# Doc pins for closed-set decision prompts (.claude/rules/user-questions.md):
# the rule's review-list print pins hold, no paragraph anywhere in the swept
# trees sends a question to a plain prompt without saying why its answer is
# open-ended, and a verified human-done option is bounded to one rerun. Each
# guard runs on the real tree and must pass.

bats_require_minimum_version 1.5.0

# What a review list must print before it asks, so the user can approve from
# the print alone. One pin per row: file|start ERE|end ERE|phrase, the phrase
# matched case-insensitively against the site with its line breaks folded to
# spaces.
PRINT_PINS=(
  ".claude/rules/user-questions.md|^## Printing a review list|^## |never a blockquote or a code fence"
  ".claude/rules/user-questions.md|^## Printing a review list|^## |in plain words with no internal ids"
)
# The trees the user-questions rule governs, minus the vendored playwright-cli
# skill, plus the single pages Claude executes that exist in an adopter tree.
# Keep in step with the rule's paths: frontmatter, except `.claude/commands`:
# GAIA keeps nothing there, and the rule names it for a project's own files.
SWEPT_DIRS=(
  .claude/skills
  .claude/agents
  apps/web/.claude/skills
)
SWEPT_PAGES=(
  ".claude/doctrine/rate-limit-checkpoint.md"
  "wiki/concepts/PR Merge Workflow.md"
  "wiki/concepts/Audit Disposition and Debt Fix.md"
  "wiki/concepts/Workflow Doctrine.md"
  "wiki/decisions/Quality Gate.md"
)
PLAIN_PROMPT_ERE='plain (prose )?(prompts?|questions?|follow-ups?|chat messages?)'
OPEN_ENDED_ERE='open-ended|free[- ]text|what to change|not present'

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
}

# site_text <file> <start ERE> <end ERE>: prints the site's lines. The EREs
# travel through ENVIRON because awk -v expands backslash escapes, which would
# strip the \. and \* the patterns rely on.
site_text() {
  SITE_START="$2" SITE_END="$3" awk '
    inside && $0 ~ ENVIRON["SITE_END"] { exit }
    !inside && $0 ~ ENVIRON["SITE_START"] { inside = 1 }
    inside { print }
  ' "$1"
}

# prints_ok <root>: checks every print pin under <root>; prints each failure on
# stderr and returns 1 when any fails.
prints_ok() {
  local root="$1" row file start end phrase text failed=0
  for row in "${PRINT_PINS[@]}"; do
    IFS='|' read -r file start end phrase <<<"$row"
    text="$(site_text "$root/$file" "$start" "$end" | tr '\n' ' ' | tr -s ' ')"
    if [ -z "$text" ]; then
      echo "site not found: $file /$start/" >&2
      failed=1
    elif ! grep -qiF -- "$phrase" <<<"$text"; then
      echo "print pin missing: $file /$start/: $phrase" >&2
      failed=1
    fi
  done
  return "$failed"
}

# swept_files <root>: prints every Markdown file the rule governs, one per line.
swept_files() {
  local root="$1" directory page
  for directory in "${SWEPT_DIRS[@]}"; do
    [ -d "$root/$directory" ] || continue
    find "$root/$directory" -name '*.md' -not -path '*/playwright-cli/*'
  done
  for page in "${SWEPT_PAGES[@]}"; do
    if [ -f "$root/$page" ]; then
      printf '%s\n' "$root/$page"
    fi
  done
}

# unjustified_plain_prompts <root>: prints "<file>: <first line>" for each
# paragraph that sends a question to a plain prompt without naming why its
# answer is open-ended, and "checked <n>" on stderr for the plain-prompt
# paragraphs it read. Returns 1 when any paragraph is unjustified.
unjustified_plain_prompts() {
  local root="$1" file found count checked=0 failed=0
  while IFS= read -r file; do
    found="$(PLAIN="$PLAIN_PROMPT_ERE" OPEN="$OPEN_ENDED_ERE" awk '
      BEGIN { RS = "" }
      tolower($0) ~ ENVIRON["PLAIN"] {
        checked++
        if (tolower($0) !~ ENVIRON["OPEN"]) {
          split($0, lines, "\n")
          print "UNJUSTIFIED " lines[1]
        }
      }
      END { print "CHECKED " checked + 0 }
    ' "$file")"
    count="$(sed -n 's/^CHECKED //p' <<<"$found")"
    checked=$((checked + count))
    if grep -q '^UNJUSTIFIED ' <<<"$found"; then
      sed -n "s|^UNJUSTIFIED |${file#"$root"/}: |p" <<<"$found"
      failed=1
    fi
  done < <(swept_files "$root")
  echo "checked $checked" >&2
  return "$failed"
}

# bats test_tags=whole-tree
@test "real tree: a review list prints what it asks to approve before asking" {
  prints_ok "$REPO_ROOT"
  # The recommendation prints as its own paragraph. A print pin cannot see that:
  # it folds line breaks away.
  awk '
    /^\*\*Recommendation:\*\*/ && previous == "" { found = 1 }
    { previous = $0 }
    END { exit !found }
  ' "$REPO_ROOT/.claude/rules/user-questions.md"
}

# bats test_tags=whole-tree
@test "real tree: every plain-prompt paragraph in the swept trees says why it is open-ended" {
  run --separate-stderr unjustified_plain_prompts "$REPO_ROOT"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  # Non-vacuous: the scan read plain-prompt paragraphs.
  [[ "$stderr" =~ checked\ ([0-9]+) ]]
  [ "${BASH_REMATCH[1]}" -gt 0 ]
}

# ---------- verified human-done option (halt questions) ----------

# A halt that only the human can clear may recommend the human-done option,
# because the next step reruns what failed; a failed rerun ends the run with no
# new continuing option, so a picker that takes the recommendation without
# acting stops one rerun later. One pin per row: file|start ERE|end ERE|phrase,
# matched like PRINT_PINS.
HALT_PINS=(
  ".claude/rules/user-questions.md|^- \*\*An \"I did it\" option|^- |may lead when the next step checks it"
  ".claude/rules/user-questions.md|^- \*\*An \"I did it\" option|^- |Rerun what failed; if it fails again, stop and offer no new way to continue"
  "wiki/decisions/Quality Gate.md|^7\. \*\*Dev smoke test|^8\. |never read or edit \`.env\`"
  "wiki/decisions/Quality Gate.md|^7\. \*\*Dev smoke test|^8\. |\`I added the line\` (Recommended)"
  "wiki/decisions/Quality Gate.md|^7\. \*\*Dev smoke test|^8\. |a second failure holds the commit"
)

# halt_pins_ok <root>: prints each missing pin on stderr; returns 1 on any.
halt_pins_ok() {
  local root="$1" row file start end phrase text failed=0
  for row in "${HALT_PINS[@]}"; do
    IFS='|' read -r file start end phrase <<<"$row"
    text="$(site_text "$root/$file" "$start" "$end" | tr '\n' ' ' | tr -s ' ')"
    if [ -z "$text" ]; then
      echo "site not found: $file /$start/" >&2
      failed=1
    elif ! grep -qiF -- "$phrase" <<<"$text"; then
      echo "halt pin missing: $file /$start/: $phrase" >&2
      failed=1
    fi
  done
  return "$failed"
}

# bats test_tags=whole-tree
@test "real tree: a verified human-done option may lead, bounded to one rerun" {
  run halt_pins_ok "$REPO_ROOT"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}
