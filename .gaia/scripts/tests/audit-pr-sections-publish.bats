#!/usr/bin/env bats
# Guards .gaia/scripts/audit-pr-sections-publish.sh, the one writer of the PR
# body's audit disposition sections, and its handoff with audit-loop-record.sh,
# which rewrites the neighbouring `## Audit rounds` span.
#
# The scripts run from a sandbox copy whose audit-dispositions-check.sh is a
# stub printing $RENDER_FILE (or failing when RENDER_FAIL is set), so a body
# fixture needs no run folder. Assertion style follows
# .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SANDBOX="$BATS_TEST_TMPDIR/scripts"
  mkdir -p "$SANDBOX"
  cp "$REPO_ROOT/.gaia/scripts/audit-pr-sections-publish.sh" "$REPO_ROOT/.gaia/scripts/audit-loop-record.sh" \
    "$REPO_ROOT/.gaia/scripts/pr-body-sections-lib.sh" "$SANDBOX/"
  printf '%s\n' '#!/usr/bin/env bash' \
    '[ -z "${RENDER_FAIL:-}" ] || exit 3' \
    'cat "$RENDER_FILE"' > "$SANDBOX/audit-dispositions-check.sh"
  export RENDER_FILE="$BATS_TEST_TMPDIR/render.md"
  START='<!-- gaia:audit-sections:start -->'
  END='<!-- gaia:audit-sections:end -->'
  ROUNDS_START='<!-- gaia:audit-rounds:start -->'
  ROUNDS_END='<!-- gaia:audit-rounds:end -->'
  WAIVED='## Waived below triage threshold (not filed)'
  OUT_OF_SCOPE='## Out-of-scope machinery findings (recorded, not filed)'
  command -v jq >/dev/null 2>&1 || skip "jq missing"
  printf '%s\n\n- a.sh:1 out-of-scope reason\n\n%s\n\n- b.sh:2 waived reason\n' "$OUT_OF_SCOPE" "$WAIVED" > "$RENDER_FILE"
}

publish() {
  run bash "$SANDBOX/audit-pr-sections-publish.sh" --root "$REPO_ROOT" --run-folder "$BATS_TEST_TMPDIR/run" --pr 7 \
    --body-in "$1" --body-out "$2"
}

line_of() {
  grep -nxF -- "$2" "$1" | head -n 1 | cut -d: -f1
}

# bats test_tags=protected
@test "a hand-written waiver line survives a publish and the next rounds record" {
  printf 'Summary\n\n%s\n\n- hand.sh:3 lane waiver\n\n## Audit rounds\n%s\nTotal rounds: 1; per member: code-audit-frontend 1; human grants: 0.\n%s\n' \
    "$WAIVED" "$ROUNDS_START" "$ROUNDS_END" > "$BATS_TEST_TMPDIR/in.md"
  publish "$BATS_TEST_TMPDIR/in.md" "$BATS_TEST_TMPDIR/published.md"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  grep -qxF -- '- hand.sh:3 lane waiver' "$BATS_TEST_TMPDIR/published.md"
  grep -qxF -- '- b.sh:2 waived reason' "$BATS_TEST_TMPDIR/published.md"
  [ "$(line_of "$BATS_TEST_TMPDIR/published.md" "$END")" -lt "$(line_of "$BATS_TEST_TMPDIR/published.md" "$ROUNDS_START")" ]
  printf '{"total":2,"members":{"code-audit-frontend":2},"grants":0}\n' > "$BATS_TEST_TMPDIR/values.json"
  run bash "$SANDBOX/audit-loop-record.sh" --pr 7 --values-json "$BATS_TEST_TMPDIR/values.json" \
    --body-in "$BATS_TEST_TMPDIR/published.md" --body-out "$BATS_TEST_TMPDIR/recorded.md"
  [ "$status" -eq 0 ]
  grep -qxF -- '- hand.sh:3 lane waiver' "$BATS_TEST_TMPDIR/recorded.md"
  grep -qxF -- '- b.sh:2 waived reason' "$BATS_TEST_TMPDIR/recorded.md"
  grep -qxF -- '- a.sh:1 out-of-scope reason' "$BATS_TEST_TMPDIR/recorded.md"
  grep -qF 'Total rounds: 2;' "$BATS_TEST_TMPDIR/recorded.md"
}

@test "a hand-written line inside the span is replaced, one under a separate heading outside it survives" {
  printf 'Summary\n\n%s\n%s\n\n- hand.sh:9 in-span waiver\n%s\n\n%s\n\n- hand.sh:9 outside waiver\n' \
    "$START" "$WAIVED" "$END" "$WAIVED" > "$BATS_TEST_TMPDIR/in.md"
  publish "$BATS_TEST_TMPDIR/in.md" "$BATS_TEST_TMPDIR/published.md"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  if grep -qxF -- '- hand.sh:9 in-span waiver' "$BATS_TEST_TMPDIR/published.md"; then return 1; fi
  grep -qxF -- '- hand.sh:9 outside waiver' "$BATS_TEST_TMPDIR/published.md"
  grep -qxF -- '- b.sh:2 waived reason' "$BATS_TEST_TMPDIR/published.md"
  [ "$(grep -cxF -- "$START" "$BATS_TEST_TMPDIR/published.md")" -eq 1 ]
}

@test "a marked foreign section above the span's own heading keeps its start and end markers together" {
  printf 'Summary\n\n%s\n<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head: abc\n<!-- gaia:pr-review:end -->\n## Audit rounds\n\nTotal: 1\n%s\n' \
    "$ROUNDS_START" "$ROUNDS_END" > "$BATS_TEST_TMPDIR/in.md"
  printf '{"total":1,"members":{"code-audit-frontend":1},"grants":0}\n' > "$BATS_TEST_TMPDIR/values.json"
  run bash "$SANDBOX/audit-loop-record.sh" --pr 7 --values-json "$BATS_TEST_TMPDIR/values.json" \
    --body-in "$BATS_TEST_TMPDIR/in.md" --body-out "$BATS_TEST_TMPDIR/recorded.md"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  [ "$(grep -cxF -- '<!-- gaia:pr-review:start -->' "$BATS_TEST_TMPDIR/recorded.md")" -eq 1 ]
  [ "$(grep -cxF -- '<!-- gaia:pr-review:end -->' "$BATS_TEST_TMPDIR/recorded.md")" -eq 1 ]
  [ "$(line_of "$BATS_TEST_TMPDIR/recorded.md" '<!-- gaia:pr-review:start -->')" -lt "$(line_of "$BATS_TEST_TMPDIR/recorded.md" '## PR review')" ]
  [ "$(line_of "$BATS_TEST_TMPDIR/recorded.md" '## PR review')" -lt "$(line_of "$BATS_TEST_TMPDIR/recorded.md" '<!-- gaia:pr-review:end -->')" ]
}

@test "an existing span is rewritten in place, idempotently, with the bytes around it kept" {
  printf 'Summary\n\n%s\n%s\n\n- stale\n%s\n\nfooter\n' "$START" "$WAIVED" "$END" > "$BATS_TEST_TMPDIR/in.md"
  publish "$BATS_TEST_TMPDIR/in.md" "$BATS_TEST_TMPDIR/once.md"
  [ "$status" -eq 0 ]
  [ "$(sed -n 1p "$BATS_TEST_TMPDIR/once.md")" = Summary ]
  [ "$(sed -n 3p "$BATS_TEST_TMPDIR/once.md")" = "$START" ]
  [ "$(tail -n 1 "$BATS_TEST_TMPDIR/once.md")" = footer ]
  grep -qxF -- '- stale' "$BATS_TEST_TMPDIR/once.md" && return 1
  publish "$BATS_TEST_TMPDIR/once.md" "$BATS_TEST_TMPDIR/twice.md"
  [ "$status" -eq 0 ]
  cmp -s "$BATS_TEST_TMPDIR/once.md" "$BATS_TEST_TMPDIR/twice.md"
}

@test "an empty render removes the span and keeps everything outside it" {
  : > "$RENDER_FILE"
  printf 'Summary\n\n%s\n\n- loose\n\n%s\n%s\n\n- marked\n%s\n' "$WAIVED" "$START" "$OUT_OF_SCOPE" "$END" > "$BATS_TEST_TMPDIR/in.md"
  publish "$BATS_TEST_TMPDIR/in.md" "$BATS_TEST_TMPDIR/out.md"
  [ "$status" -eq 0 ]
  grep -qF 'gaia:audit-sections' "$BATS_TEST_TMPDIR/out.md" && return 1
  grep -qxF -- '- marked' "$BATS_TEST_TMPDIR/out.md" && return 1
  grep -qxF -- '- loose' "$BATS_TEST_TMPDIR/out.md"
  [ "$(sed -n 1p "$BATS_TEST_TMPDIR/out.md")" = Summary ]
}

@test "a failed render or malformed markers write nothing" {
  printf 'Summary\n' > "$BATS_TEST_TMPDIR/in.md"
  RENDER_FAIL=1 publish "$BATS_TEST_TMPDIR/in.md" "$BATS_TEST_TMPDIR/failed.md"
  [ "$status" -eq 2 ]
  [ ! -e "$BATS_TEST_TMPDIR/failed.md" ]
  printf 'Summary\n%s\nno end\n' "$START" > "$BATS_TEST_TMPDIR/unbalanced.md"
  publish "$BATS_TEST_TMPDIR/unbalanced.md" "$BATS_TEST_TMPDIR/refused.md"
  [ "$status" -eq 1 ]
  [ ! -e "$BATS_TEST_TMPDIR/refused.md" ]
}
