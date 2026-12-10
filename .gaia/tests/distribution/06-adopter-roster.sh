#!/usr/bin/env bash
# 06-adopter-roster.sh
#
# Proves the roster check holds on the release-scrubbed ADOPTER shape, not
# only on the maintainer tree.
#
# Assertions, in order:
#   1. The staged tree carries no .bats file (an adopter starts with no shell
#      suites), and the check exits 0 on the scrubbed, marker-stripped tree
#      once it is indexed, with no invariant skipped. That exit 0 includes
#      the zero-match invariant: every glob of the shell member matches a
#      tracked file or, for `**/*.bats`, sits on the check's zero-match
#      allowlist, even with no adopter shell present.
#   2. Guard can fail: a scratch roster copy with a misspelled glob added to
#      the frontend member makes the same check fail, naming that glob.
#   3. The staged roster is the adopter shape: its members are exactly the
#      source roster's non-maintainer members, which include the frontend,
#      workflow and shell members. Neither the source tree nor the staged one
#      holds a .claude/agents/code-audit-*.md: members are routing labels.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/lib/lib.sh"

require_command rsync "rsync required for staging build"

CLI="$PROJECT_ROOT/.gaia/cli/gaia-maintainer"
if [ ! -x "$CLI" ]; then
  fail "maintainer CLI binary missing or not executable: $CLI (run 'pnpm -C .gaia/cli bundle')"
  exit 1
fi

STAGING="$(mktemp -d -t gaia-dist-adopter-roster-XXXXXX)"
trap 'rm -rf "$STAGING"' EXIT

"$HERE/lib/build-staging.sh" "$STAGING" \
  || { fail "build-staging failed"; exit 1; }

CHECK="$STAGING/.gaia/scripts/verify-audit-roster.sh"
ROSTER="$STAGING/.gaia/audit-ci.yml"

# member_names ROSTER_FILE
member_names() {
  sed -n 's/^  - name:[[:space:]]*\([^[:space:]#]*\).*$/\1/p' "$1" | sort
}

# --- Assertion 1: the check exits 0 on the scrubbed tree ---------------
#
# The staged tree is indexed first, the state an adopter's first commit
# leaves it in: the coverage and zero-match invariants read `git ls-files`
# and skip on a tree that is not a repository root, so without the index this
# assertion would pass with both of them never run. An index is enough; no
# commit is needed for `ls-files` to see the tree.
staged_bats_files="$(find "$STAGING" -name '*.bats' -not -path '*/node_modules/*' -print)"
if [ -n "$staged_bats_files" ]; then
  log "staged .bats files:"
  printf '%s\n' "$staged_bats_files" >&2
  fail "the staged tree ships a .bats file, so the no-adopter-shell premise of the zero-match check does not hold"
  exit 1
fi
git -C "$STAGING" init -q || { fail "git init of the staged tree failed"; exit 1; }
git -C "$STAGING" add -A || { fail "git add of the staged tree failed"; exit 1; }
CHECK_OUTPUT=""
CHECK_EXIT_STATUS=0
CHECK_OUTPUT="$(bash "$CHECK" --root "$STAGING" --config "$ROSTER" 2>&1)" || CHECK_EXIT_STATUS=$?
if [ "$CHECK_EXIT_STATUS" -ne 0 ]; then
  log "verify-audit-roster.sh failed on scrubbed tree, full output:"
  printf '%s\n' "$CHECK_OUTPUT" >&2
  fail "roster check exited $CHECK_EXIT_STATUS on scrubbed adopter tree, expected 0"
  exit 1
fi
if grep -qF "SKIPPED" <<<"$CHECK_OUTPUT"; then
  log "verify-audit-roster.sh output on scrubbed tree:"
  printf '%s\n' "$CHECK_OUTPUT" >&2
  fail "roster check skipped an invariant on the indexed staged tree, so its exit 0 proves nothing"
  exit 1
fi

# --- Assertion 2: the zero-match invariant can fail ----------------------
MISSPELLED_ROSTER="$STAGING/.gaia/audit-ci-misspelled.yml"
sed 's|^      - "apps/web/app/\*\*"$|&\
      - "apps/web/apps/**"|' "$ROSTER" > "$MISSPELLED_ROSTER"
if cmp -s "$ROSTER" "$MISSPELLED_ROSTER"; then
  fail "could not plant a misspelled glob in the roster copy"
  exit 1
fi
MISSPELLED_EXIT_STATUS=0
MISSPELLED_OUTPUT="$(bash "$CHECK" --root "$STAGING" --config "$MISSPELLED_ROSTER" 2>&1)" || MISSPELLED_EXIT_STATUS=$?
rm -f "$MISSPELLED_ROSTER"
if [ "$MISSPELLED_EXIT_STATUS" -eq 0 ]; then
  fail "guard-can-fail: the roster check accepted a glob (apps/web/apps/**) that matches no file"
  exit 1
fi
if ! grep -qF "apps/web/apps/**" <<<"$MISSPELLED_OUTPUT"; then
  printf '%s\n' "$MISSPELLED_OUTPUT" >&2
  fail "guard-can-fail: the roster check failed without naming the misspelled glob"
  exit 1
fi

# --- Assertion 3: the staged roster is the adopter shape ---------------
staged_members="$(member_names "$ROSTER")"
expected_members="$(member_names "$PROJECT_ROOT/.gaia/audit-ci.yml" | grep -v '^code-audit-maintainer-')"
if [ -z "$expected_members" ] || [ "$staged_members" != "$expected_members" ]; then
  log "staged roster members:"
  printf '%s\n' "$staged_members" >&2
  log "expected (source roster's non-maintainer members):"
  printf '%s\n' "$expected_members" >&2
  fail "staged roster is not exactly the source roster's non-maintainer members (adopter shape)"
  exit 1
fi
for adopter_member in code-audit-frontend code-audit-github-workflows code-audit-shell; do
  grep -qxF "$adopter_member" <<<"$staged_members" \
    || { fail "staged roster lacks the adopter member $adopter_member"; exit 1; }
done
shopt -s nullglob
member_definitions=("$PROJECT_ROOT"/.claude/agents/code-audit-*.md "$STAGING"/.claude/agents/code-audit-*.md)
shopt -u nullglob
if [ "${#member_definitions[@]}" -gt 0 ]; then
  fail "a roster member has an agent file again: ${member_definitions[*]}"
  exit 1
fi

pass "the roster check and the adopter roster shape hold on the scrubbed adopter tree"
