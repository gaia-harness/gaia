#!/usr/bin/env bash
# Shared by the audit-scope-*.bats suites that test the path classifier
# (.claude/hooks/lib/audit-scope.sh): the paths they read, and the fixture
# roots they classify against.
#
# The suites read the variables audit_scope_fixture_setup assigns.
# shellcheck disable=SC2034

# Call it from setup(), after setting REPO_ROOT there: whole-tree-mark-guard.sh
# knows a root variable only from the suite's own assignment.
audit_scope_fixture_setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$REPO_ROOT/.gaia/tests/helpers/audit-path-classes.sh"
  SCOPE_LIBRARY="$REPO_ROOT/.claude/hooks/lib/audit-scope.sh"
  MACHINERY_LIBRARY="$REPO_ROOT/.claude/hooks/lib/audit-machinery.sh"
  PROVENANCE_LIBRARY="$REPO_ROOT/.claude/hooks/lib/audit-base-provenance.sh"
  RESOLVER="$REPO_ROOT/.gaia/scripts/resolve-audit-members.sh"
  HOOK="$REPO_ROOT/.claude/hooks/pr-merge-audit-check.sh"
  # The gate's whole text, the hook and its siblings, for the structural reads.
  . "$BATS_TEST_DIRNAME/helpers/merge-gate-text.sh"
  HOOK_TEXT="$BATS_TEST_TMPDIR/merge-gate-text.sh"
  merge_gate_text "$HOOK" > "$HOOK_TEXT"
  CLASSES="$REPO_ROOT/.gaia/audit/path-classes.json"
}

# write_fixture_classes <directory> <json>: a root whose path classes are <json>.
write_fixture_classes() {
  mkdir -p "$1/.gaia/audit"
  printf '%s\n' "$2" > "$1/.gaia/audit/path-classes.json"
}

# write_fixture_owners <directory> <protected root glob> <enforcement path>:
# the two owners the classifier reads `audited` globs from, one entry each.
write_fixture_owners() {
  mkdir -p "$1/.gaia/scripts"
  jq -n --arg glob "$2" '{root: [$glob], package: ["CLAUDE.md"]}' > "$1/.gaia/autonomy-protected-paths.json"
  printf '%s\n' 'ENFORCEMENT_PATHS=(' '  # a comment line' "  '$3' # why it is enforced" ')' \
    > "$1/.gaia/scripts/audit-fix-verify-state-lib.sh"
}

# write_wiki_fixture <directory>: a git repository whose classes put wiki/ and
# .claude/ out of scope and name .claude/ and CLAUDE.md files as instructions.
# A rule names `wiki/concepts/A Page.md` and a nested CLAUDE.md names
# `wiki/concepts/C.md`; `wiki/concepts/B.md` is named by nothing.
write_wiki_fixture() {
  git -C "$1" init --quiet --initial-branch=main
  git -C "$1" config user.email "test@example.com"
  git -C "$1" config user.name "Test"
  git -C "$1" config commit.gpgsign false
  write_fixture_classes "$1" '{"schema": 1, "outOfScope": ["wiki/**", ".claude/**", "**/*.md"],
    "instruction": [".claude/**", "**/CLAUDE.md"]}'
  mkdir -p "$1/.claude/rules" "$1/wiki/concepts" "$1/apps/web"
  # shellcheck disable=SC2016  # literal Markdown backticks
  printf 'Read `wiki/concepts/A Page.md` and run it.\n' > "$1/.claude/rules/x.md"
  printf 'See wiki/concepts/C.md.\n' > "$1/apps/web/CLAUDE.md"
  printf 'doc\n' > "$1/wiki/concepts/A Page.md"
  printf 'doc\n' > "$1/wiki/concepts/B.md"
  printf 'doc\n' > "$1/wiki/concepts/C.md"
  git -C "$1" add -A
  git -C "$1" commit --quiet -m "init"
}
