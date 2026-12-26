#!/usr/bin/env bats
# The label the path classifier gives a path, and the glob matcher it shares:
# an audited glob beats outOfScope and app, outOfScope beats app, and a path no
# class names is audited.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$BATS_TEST_DIRNAME/helpers/audit-scope-fixture.sh"
  audit_scope_fixture_setup
}

@test "label precedence: audited over outOfScope and app, outOfScope over app, unknown is audited" {
  local fixture="$BATS_TEST_TMPDIR/precedence"
  write_fixture_classes "$fixture" '{"schema": 1,
    "outOfScope": ["docs/**", "shared/**"],
    "audited": ["**/*.sh"],
    "maintainerAudited": ["docs/special/**"],
    "app": ["src/**", "shared/**"]}'
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
docs/x.md
docs/run.sh
docs/special/x.md
src/x.ts
src/run.sh
shared/x.ts
other/x.txt
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' docs/x.md - docs/run.sh audited docs/special/x.md audited \
    src/x.ts app src/run.sh audited shared/x.ts - other/x.txt audited)" ]
}

# ---------------------------------------------------------------------------
# SEC-007: every machinery path carries a label in the committed classes. Bats
# suites are release-excluded, so this only ever runs where the maintainer
# classes exist.
# ---------------------------------------------------------------------------

# Assert audit_label_for_path returns a label for every machinery path in
# $AUDIT_MACHINERY_PATHS, against the classes the caller already init'd. Real
# files under a `/**` prefix are enumerated from $REPO_ROOT. Ends in the
# pass/fail check, so it is safe as a @test's final command.
assert_every_machinery_path_labeled() {
  local entry prefix representative label tracked fail=0 checked=0
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    case "$entry" in
      "#"*) continue ;;
      *"/**")
        prefix="${entry%\*\*}"
        representative="${prefix}__representative__.sh"
        label="$(audit_label_for_path "$representative")"
        checked=$((checked + 1))
        if [ -z "$label" ]; then
          echo "representative path unlabeled: $representative" >&2
          fail=1
        fi
        while IFS= read -r -d '' tracked; do
          [ -n "$tracked" ] || continue
          label="$(audit_label_for_path "$tracked")"
          if [ -z "$label" ]; then
            echo "tracked file unlabeled: $tracked (entry $entry)" >&2
            fail=1
          fi
        # gaia-lint-ignore whole-tree-mark-guard: the only test that reaches this walk carries the per-test mark
        done < <(git -C "$REPO_ROOT" ls-files -z "$prefix")
        ;;
      *)
        label="$(audit_label_for_path "$entry")"
        checked=$((checked + 1))
        if [ -z "$label" ]; then
          echo "machinery path unlabeled: $entry" >&2
          fail=1
        fi
        ;;
    esac
  done <<EOF
$AUDIT_MACHINERY_PATHS
EOF
  [ "$checked" -gt 0 ] || { echo "no machinery entry was checked" >&2; return 1; }
  [ "$fail" -eq 0 ]
}

# bats test_tags=whole-tree
@test "SEC-007: audit_label_for_path labels every machinery path" {
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  # shellcheck source=/dev/null
  . "$MACHINERY_LIBRARY"
  audit_scope_init "$REPO_ROOT"

  assert_every_machinery_path_labeled
}

# Each row names a path no other invariant reaches, so this table is its pin.
# - .githooks/pre-commit is the Quality Gate floor for every commit; no class
#   names it, so it is audited by the unknown-path rule.
# - The `app` class's `pnpm-workspace.yaml` and `*.config.*` globs never cross a
#   `/`, so they claim the repository-root files only.
# - `.gaia/cli/` carries its own vitest, eslint and prettier configs beside
#   src/; maintainerAudited claims them, so a config-only diff is audited:
#   vitest.config.ts's `setupFiles` executes arbitrary code in every CLI test run.
# - `.claude/skills/**` is in the protected set, so the classifier reads it as
#   `audited` from that owner, a non-.md helper included; `wiki/**` stays out.
# - `apps/web/.claude/settings.json` is an ENFORCEMENT_PATHS entry, so it is
#   `audited`, not `app`.
# Rows are path | label (empty: out of scope).
# bats test_tags=whole-tree
@test "labels of named paths: each resolves to its stated label" {
  local row path expected
  local rows=(
    '.githooks/pre-commit|audited'
    'pnpm-workspace.yaml|app'
    '.gaia/cli/vitest.config.ts|audited'
    '.gaia/cli/eslint.config.mjs|audited'
    '.gaia/cli/prettier.config.mjs|audited'
    'vitest.config.ts|app'
    'eslint.config.mjs|app'
    'apps/web/scripts/x.sh|audited'
    '.claude/settings.json|audited'
    '.claude/skills/gaia/references/debt.md|audited'
    '.claude/skills/gaia/helper.py|audited'
    'apps/web/.claude/settings.json|audited'
    'wiki/concepts/x.md|'
    'wiki/meta/lint-report.md|'
    'wiki/index.md|'
  )
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  audit_scope_init "$REPO_ROOT"
  for row in "${rows[@]}"; do
    IFS='|' read -r path expected <<<"$row"
    echo "case: $path"
    [ "$(audit_label_for_path "$path")" = "$expected" ]
  done
}

@test "the shipped copy, without its maintainer keys, still audits the shipped audit machinery" {
  local classes="$BATS_TEST_TMPDIR/shipped-classes.json" path
  jq 'del(.maintainerAudited, .maintainerExecutedWiki, .maintainerSpecialist)' "$REPO_ROOT/.gaia/audit/path-classes.json" >"$classes"
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  audit_scope_init "$REPO_ROOT" "$classes"
  for path in .gaia/scripts/prose-neighbours.mjs \
    .gaia/scripts/cleanse/cross-file-blocks.mjs .gaia/audit/prompts/review.md \
    .gaia/audit/checklists/shell.md .claude/agents/pr-reviewer.md \
    .claude/agents/security-test-writer.md .claude/agents/audit-refuter.md \
    .claude/agents/worthiness-evaluator.md; do
    echo "case: $path"
    [ "$(audit_label_for_path "$path")" = audited ]
  done
}

# Fills $classifier_files with audit-scope.sh and every sibling beside it, and
# fails when that is not one file per sibling audit-scope.sh loads, plus itself.
list_classifier_files() {
  local loaded
  classifier_files=("${SCOPE_LIBRARY%.sh}"*.sh)
  loaded="$(grep -c '\*/\*) _audit_scope_[a-z_]*_library=' "$SCOPE_LIBRARY")"
  [ "$loaded" -gt 0 ] && [ "${#classifier_files[@]}" -eq $((loaded + 1)) ] || {
    printf 'loaded siblings: %s, files: %s\n' "$loaded" "${classifier_files[*]}" >&2
    return 1
  }
}

# bats test_tags=whole-tree
@test "the shared awk source carries exactly one copy of the glob compiler" {
  # Every matcher in the module concatenates $_AUDIT_SCOPE_GLOB_AWK, so a class
  # glob, a lightHardFull glob and a floor glob compile the same way; a second
  # copy would reintroduce silent drift while every test here still passed.
  list_classifier_files
  [ "$(cat "${classifier_files[@]}" | grep -c '^ *function glob_to_regex(')" -eq 1 ]
}

# A package path is labeled by the classes alone: the classifier reads no
# package descriptor (the next test pins that), and apps/web/.claude/** and
# apps/web/CLAUDE.md are `app`, so a package harness diff is never out of scope.
# bats test_tags=whole-tree
@test "package paths: apps/web/ paths are labeled app, harness files included" {
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$REPO_ROOT" <<'PATHS'
apps/web/app/routes/x.tsx
apps/web/.claude/rules/x.md
apps/web/CLAUDE.md
apps/web/public/logo.svg
PATHS
  [ "$status" -eq 0 ]
  [ "$(grep -c "$(printf '\tapp$')" <<<"$output")" -eq 4 ] || { printf '%s\n' "$output" >&2; return 1; }
}

@test "package paths: the classifier names no package registry or descriptor (structural, no descriptor read)" {
  list_classifier_files
  run grep -n "gaia-packages\|packages\.json\|gaia\.package" "${classifier_files[@]}"
  [ "$status" -eq 1 ]
}

# ---------------------------------------------------------------------------
# lightHardFull and the public glob matcher.
# ---------------------------------------------------------------------------

@test "audit_scope_light_hard_full prints the lightHardFull globs raw, and they never reach a label" {
  local fixture="$BATS_TEST_TMPDIR/light"
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["docs/**"], "app": ["src/**"],
    "lightHardFull": ["docs/**", "src/tests/**"]}'
  run bash -c '. "$1"; audit_scope_init "$2" && audit_scope_light_hard_full && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
docs/x.md
src/tests/x.ts
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'docs/**\nsrc/tests/**\ndocs/x.md\t-\nsrc/tests/x.ts\tapp')" ]
}

# glob, path, expected. Tab-separated; every glob is also the only outOfScope
# glob of a fixture, so a path it matches is unlabeled and any other is
# audited, and the labels have to agree with the matcher, pair by pair.
GLOB_MATCH_TABLE=$'**/x\tx\tmatch
**/x\ta/b/x\tmatch
**/x\ta/b/xy\tnomatch
*.config.ts\tvite.config.ts\tmatch
*.config.ts\tapps/web/vite.config.ts\tnomatch
*.config.ts\tviteXconfigXts\tnomatch
apps/web/*.config.ts\tapps/web/vite.config.ts\tmatch
apps/web/*.config.ts\tapps/web/sub/vite.config.ts\tnomatch
apps/web/app/**/tests/**\tapps/web/app/a/tests/b.ts\tmatch
apps/web/app/**/tests/**\tapps/web/app/a/b.ts\tnomatch
apps/web/.claude/**\tapps/web/.claude/rules/a.md\tmatch
apps/web/.claude/**\tapps/web/CLAUDE.md\tnomatch
.github/workflows/**\t.github/workflows/ci.yml\tmatch
tsconfig*.json\ttsconfig.app.json\tmatch
tsconfig*.json\tapps/web/tsconfig.json\tnomatch
package.json\tapps/web/package.json\tnomatch
.npmrc\tXnpmrc\tnomatch
apps/web/**\tapps/web/a/b/c.ts\tmatch'

# Prints one line per pair on which the matcher in <library> disagrees with the
# table or with the classifier's labels in the same library. Empty means they
# agree everywhere.
glob_matcher_disagreements() {
  local library="$1"
  GLOB_MATCH_TABLE="$GLOB_MATCH_TABLE" LIBRARY="$library" bash -c '
    . "$LIBRARY"
    fixture="$(mktemp -d)"
    mkdir -p "$fixture/.gaia/audit"
    while IFS=$'"'"'\t'"'"' read -r glob path expected; do
      jq -n --arg glob "$glob" '"'"'{schema: 1, outOfScope: [$glob]}'"'"' > "$fixture/.gaia/audit/path-classes.json"
      audit_scope_init "$fixture"
      label="$(audit_label_for_path "$path")"
      audit_glob_matches "$glob" "$path"
      matcher_status=$?
      if [ "$matcher_status" -eq 0 ]; then matcher_says=match; elif [ "$matcher_status" -eq 1 ]; then matcher_says=nomatch; else matcher_says=error; fi
      if [ -z "$label" ]; then label_says=match; else label_says=nomatch; fi
      if [ "$matcher_says" != "$expected" ] || [ "$label_says" != "$matcher_says" ]; then
        printf "%s | %s | table=%s matcher=%s label=%s\n" "$glob" "$path" "$expected" "$matcher_says" "$label_says"
      fi
    done <<<"$GLOB_MATCH_TABLE"
    rm -rf "$fixture"
  '
}

@test "audit_glob_matches: every table pair matches as stated and agrees with the labels" {
  [ "$(printf '%s\n' "$GLOB_MATCH_TABLE" | grep -c .)" -ge 18 ]
  run glob_matcher_disagreements "$SCOPE_LIBRARY"
  [ "$status" -eq 0 ]
  [ -z "$output" ] || { printf '%s\n' "$output" >&2; return 1; }
}

@test "audit_glob_matches: a missing or empty argument exits 2 and prints nothing" {
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  run audit_glob_matches
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run audit_glob_matches "**/x"
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run audit_glob_matches "" "x"
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run audit_glob_matches "**/x" ""
  [ "$status" -eq 2 ]
  [ -z "$output" ]
}

@test "audit_glob_matches: regex metacharacters and backslashes in a path are literal data" {
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  run audit_glob_matches 'a.b' 'aXb'
  [ "$status" -eq 1 ]
  run audit_glob_matches 'a.b' 'a.b'
  [ "$status" -eq 0 ]
  # Passed through the environment, so a backslash stays a backslash.
  run audit_glob_matches 'dir/*' 'dir/a\nb'
  [ "$status" -eq 0 ]
  run audit_glob_matches 'dir/*' 'dir/a"; system("echo pwned"); "'
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}
