#!/usr/bin/env bats
# The path classifier's derived wiki scope: a wiki page an instruction file
# names is audited, although the classes put wiki/ out of scope.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  # shellcheck disable=SC2034  # the helper sourced below reads it
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$BATS_TEST_DIRNAME/helpers/audit-scope-fixture.sh"
  audit_scope_fixture_setup
}

@test "derived wiki scope: a page an instruction file names is audited, an unnamed page is not" {
  local fixture="$BATS_TEST_TMPDIR/derived"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/concepts/A Page.md
wiki/concepts/B.md
wiki/concepts/C.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' 'wiki/concepts/A Page.md' audited wiki/concepts/B.md - wiki/concepts/C.md audited)" ]
}

@test "derived wiki scope: a report under wiki/meta/ and wiki/index.md are not audited though an instruction file names them" {
  local fixture="$BATS_TEST_TMPDIR/reports"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  mkdir -p "$fixture/wiki/meta"
  printf 'Write wiki/meta/lint-report.md, then read wiki/index.md and wiki/concepts/index.md.\n' > "$fixture/.claude/rules/y.md"
  printf 'doc\n' > "$fixture/wiki/meta/lint-report.md"
  printf 'doc\n' > "$fixture/wiki/index.md"
  printf 'doc\n' > "$fixture/wiki/concepts/index.md"
  git -C "$fixture" add -A
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/meta/lint-report.md
wiki/index.md
wiki/concepts/index.md
wiki/concepts/A Page.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' wiki/meta/lint-report.md - wiki/index.md - wiki/concepts/index.md audited 'wiki/concepts/A Page.md' audited)" ]
}

@test "derived wiki scope: a classifier copied without its wiki sibling refuses to init, naming it" {
  local fixture="$BATS_TEST_TMPDIR/lone" scratch="$BATS_TEST_TMPDIR/lone-library" name sibling
  mkdir -p "$fixture" "$scratch"
  write_wiki_fixture "$fixture"
  # The owners sibling is required the same way, so each is left out in turn.
  for name in audit-scope-wiki.sh audit-scope-owners.sh; do
    for sibling in absent unsourceable; do
      cp "$SCOPE_LIBRARY" "${SCOPE_LIBRARY%/*}/audit-scope-wiki.sh" "${SCOPE_LIBRARY%/*}/audit-scope-owners.sh" "$scratch/"
      if [ "$sibling" = absent ]; then rm "$scratch/$name"; else printf 'return 1\n' > "$scratch/$name"; fi
      run bash -c '. "$1/audit-scope.sh"; audit_scope_init "$2"' _ "$scratch" "$fixture"
      [ "$status" -eq 1 ] || { echo "$name $sibling: $status $output"; return 1; }
      grep -qF "$name" <<<"$output" || { echo "$name $sibling: $output"; return 1; }
    done
  done
}

# bats test_tags=protected
@test "derived wiki scope: a named page whose file name holds ? is audited" {
  local fixture="$BATS_TEST_TMPDIR/derived-question-mark"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  printf 'Read `wiki/concepts/Why GAIA?.md` first.\n' > "$fixture/.claude/rules/y.md"
  printf 'doc\n' > "$fixture/wiki/concepts/Why GAIA?.md"
  git -C "$fixture" add -A
  git -C "$fixture" commit --quiet -m "question mark page"
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/concepts/Why GAIA?.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s' 'wiki/concepts/Why GAIA?.md' audited)" ]
}

@test "derived wiki scope: under a named tree-ish, a page the branch adds is audited when that commit's instruction files name it" {
  local fixture="$BATS_TEST_TMPDIR/derived-treeish-added" base
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  printf 'Read wiki/concepts/New.md first.\n' > "$fixture/.claude/rules/y.md"
  git -C "$fixture" add -A
  git -C "$fixture" commit --quiet -m "base names a page it lacks"
  base="$(git -C "$fixture" rev-parse HEAD)"
  printf 'doc\n' > "$fixture/wiki/concepts/New.md"
  git -C "$fixture" add -A
  git -C "$fixture" commit --quiet -m "branch adds the page"
  run bash -c '. "$1"; audit_scope_init "$2" "" "" "" "$3" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" "$base" <<'PATHS'
wiki/concepts/New.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s' wiki/concepts/New.md audited)" ]
}

@test "derived wiki scope: a named tree-ish derives from that commit's instruction files, not the working tree" {
  local fixture="$BATS_TEST_TMPDIR/derived-treeish" base
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  base="$(git -C "$fixture" rev-parse HEAD)"
  printf 'Nothing here.\n' > "$fixture/.claude/rules/x.md"
  printf 'Read wiki/concepts/B.md.\n' > "$fixture/apps/web/CLAUDE.md"
  run bash -c '. "$1"; audit_scope_init "$2" "" "" "" "$3" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" "$base" <<'PATHS'
wiki/concepts/A Page.md
wiki/concepts/B.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' 'wiki/concepts/A Page.md' audited wiki/concepts/B.md -)" ]
}

@test "derived wiki scope: outside a git repository the set is empty and the init succeeds" {
  local fixture="$BATS_TEST_TMPDIR/derived-no-git"
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["wiki/**", ".claude/**"], "instruction": [".claude/**"]}'
  mkdir -p "$fixture/.claude/rules" "$fixture/wiki"
  printf 'wiki/a.md\n' > "$fixture/.claude/rules/x.md"
  run bash -c 'export GIT_CEILING_DIRECTORIES="${2%/*}"; . "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/a.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' wiki/a.md -)" ]
}

# bats test_tags=protected
@test "derived wiki scope: grep.lineNumber and grep.column in git config still derive the named pages" {
  local fixture="$BATS_TEST_TMPDIR/derived-grep-config"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  git -C "$fixture" config grep.lineNumber true
  git -C "$fixture" config grep.column true
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/concepts/A Page.md
wiki/concepts/C.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' 'wiki/concepts/A Page.md' audited wiki/concepts/C.md audited)" ]
}

# bats test_tags=protected
@test "derived wiki scope: a named page the branch deleted is audited when the init names a page base" {
  local fixture="$BATS_TEST_TMPDIR/derived-deleted" base
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  base="$(git -C "$fixture" rev-parse HEAD)"
  git -C "$fixture" rm --quiet "wiki/concepts/A Page.md"
  git -C "$fixture" commit --quiet -m "delete a named page"
  run bash -c '. "$1"; audit_scope_init "$2" "" "" "" "" "$3" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" "$base" <<'PATHS'
wiki/concepts/A Page.md
wiki/concepts/B.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' 'wiki/concepts/A Page.md' audited wiki/concepts/B.md -)" ]
}

@test "derived wiki scope: an unreadable page base fails the init" {
  local fixture="$BATS_TEST_TMPDIR/derived-bad-base"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  run bash -c '. "$1"; audit_scope_init "$2" "" "" "" "" no-such-ref' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -ne 0 ]
}

# A failed match step is a set that was never computed, so the init refuses
# rather than answering with an empty set: an awk wrapper fails only that step.
@test "derived wiki scope: a failed page match fails the init instead of returning an empty set" {
  local fixture="$BATS_TEST_TMPDIR/derived-awk-fail" wrapper="$BATS_TEST_TMPDIR/awk-wrapper" real_awk
  mkdir -p "$fixture" "$wrapper"
  write_wiki_fixture "$fixture"
  real_awk="$(command -v awk)"
  printf '#!/usr/bin/env bash\ncase "$*" in *"seen["*) exit 2 ;; esac\nexec "%s" "$@"\n' "$real_awk" > "$wrapper/awk"
  chmod +x "$wrapper/awk"
  run env PATH="$wrapper:$PATH" bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -ne 0 ]
}

@test "derived wiki scope: a failed page-list filter fails the init instead of returning an empty set" {
  local fixture="$BATS_TEST_TMPDIR/derived-filter-fail" wrapper="$BATS_TEST_TMPDIR/filter-awk-wrapper" real_awk
  mkdir -p "$fixture" "$wrapper"
  write_wiki_fixture "$fixture"
  real_awk="$(command -v awk)"
  printf '#!/usr/bin/env bash\ncase "$*" in *"^wiki"*) exit 2 ;; esac\nexec "%s" "$@"\n' "$real_awk" > "$wrapper/awk"
  chmod +x "$wrapper/awk"
  run env PATH="$wrapper:$PATH" bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -ne 0 ]
}

# The set costs one `git grep` per init, never one per page or path: a git
# wrapper on PATH counts the grep calls one init makes over three pages.
@test "derived wiki scope: one init runs exactly one git grep" {
  local fixture="$BATS_TEST_TMPDIR/derived-cost" wrapper="$BATS_TEST_TMPDIR/git-wrapper" real_git
  mkdir -p "$fixture" "$wrapper"
  write_wiki_fixture "$fixture"
  real_git="$(command -v git)"
  printf '#!/usr/bin/env bash\nfor argument in "$@"; do [ "$argument" = grep ] && printf "grep\\n" >> "%s/calls"; done\nexec "%s" "$@"\n' \
    "$BATS_TEST_TMPDIR" "$real_git" > "$wrapper/git"
  chmod +x "$wrapper/git"
  run env PATH="$wrapper:$PATH" bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -eq 0 ]
  [ "$(grep -c '^grep$' "$BATS_TEST_TMPDIR/calls")" -eq 1 ]
}
